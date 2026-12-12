import csv
import io
import os
import tempfile
from unittest import mock

from django.contrib.admin import site
from django.core.exceptions import ValidationError
from django.core.management import CommandError, call_command
from django.test import TestCase
from rest_framework.test import APIClient

from api.models import APIKey, UserRole
from services.user_roles import PiaUnavailable, role_for, verify_pia_token


def _resp(status, body=None):
    m = mock.Mock(status_code=status)
    m.json.return_value = body or {}
    return m


class LastAdminTest(TestCase):
    def test_last_admin_cannot_be_demoted_or_deleted(self):
        a = UserRole.objects.create(pia_user_id='1', role=UserRole.ADMIN)
        a.role = UserRole.OPS
        with self.assertRaises(ValidationError):
            a.save()
        with self.assertRaises(ValidationError):
            a.delete()

    def test_with_a_second_admin_it_is_allowed(self):
        a = UserRole.objects.create(pia_user_id='1', role=UserRole.ADMIN)
        UserRole.objects.create(pia_user_id='2', role=UserRole.ADMIN)
        a.role = UserRole.OPS
        a.save()
        self.assertEqual(role_for('1'), 'ops')

    def test_form_validation_refuses_demoting_the_last_admin(self):
        a = UserRole.objects.create(pia_user_id='1', role=UserRole.ADMIN)
        a.role = UserRole.OPS
        with self.assertRaises(ValidationError):
            a.full_clean()

    def test_admin_bulk_delete_keeps_one_admin(self):
        UserRole.objects.create(pia_user_id='1', role=UserRole.ADMIN)
        UserRole.objects.create(pia_user_id='2', role=UserRole.ADMIN)
        model_admin = site._registry[UserRole]
        with mock.patch.object(model_admin, 'message_user'):
            model_admin.delete_queryset(None, UserRole.objects.all())
        self.assertEqual(UserRole.objects.filter(role=UserRole.ADMIN).count(), 1)

    def test_no_row_is_editor(self):
        self.assertEqual(role_for('999'), 'editor')


class VerifyTokenTest(TestCase):
    def test_active_user(self):
        with mock.patch('services.user_roles.requests.post', return_value=_resp(200, {'id': 7})):
            self.assertEqual(verify_pia_token('t'), {'pia_user_id': '7'})

    def test_refused_or_switched_off(self):
        with mock.patch('services.user_roles.requests.post', return_value=_resp(401)):
            self.assertIsNone(verify_pia_token('t'))
        with mock.patch('services.user_roles.requests.post',
                        return_value=_resp(200, {'id': 7, 'registration_status': 'INACTIVE'})):
            self.assertIsNone(verify_pia_token('t'))

    def test_outage_is_not_a_refusal(self):
        block_page = _resp(403)
        block_page.json.side_effect = ValueError  # a firewall's HTML, not PIA
        for reply in (_resp(502), _resp(429), block_page):
            with mock.patch('services.user_roles.requests.post', return_value=reply):
                with self.assertRaises(PiaUnavailable):
                    verify_pia_token('t')


class ResolveViewTest(TestCase):
    def setUp(self):
        key = APIKey.objects.create(name='OPS-T', key=APIKey.generate_key('OPS-T'), is_ops_team=True)
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {key.key}')
        UserRole.objects.create(pia_user_id='7', role=UserRole.ADMIN)

    def _post(self, **body):
        return self.client.post('/api/ops/user-roles/resolve', body, format='json')

    def test_role_comes_from_the_id_pia_returns(self):
        with mock.patch('services.user_roles.requests.post', return_value=_resp(200, {'id': 7})):
            r = self._post(token='abc')
        self.assertEqual((r.status_code, r.json()['role'], r.json()['active']), (200, 'admin', True))

    def test_an_id_named_by_the_caller_is_ignored(self):
        with mock.patch('services.user_roles.requests.post', return_value=_resp(200, {'id': 8})):
            r = self._post(token='abc', pia_user_id='7', id='7')
        self.assertEqual((r.json()['pia_user_id'], r.json()['role']), ('8', 'editor'))

    def test_unknown_person_is_editor_and_inactive_is_flagged(self):
        with mock.patch('services.user_roles.requests.post', return_value=_resp(200, {'id': 8})):
            self.assertEqual(self._post(token='abc').json()['role'], 'editor')
        with mock.patch('services.user_roles.requests.post', return_value=_resp(401)):
            self.assertFalse(self._post(token='abc').json()['active'])

    def test_missing_token_and_outage(self):
        self.assertEqual(self._post().status_code, 400)
        with mock.patch('services.user_roles.requests.post', return_value=_resp(503)):
            self.assertEqual(self._post(token='abc').status_code, 503)

    def test_non_ops_key_is_refused(self):
        plain = APIKey.objects.create(name='PLAIN', key=APIKey.generate_key('PLAIN'))
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f'Bearer {plain.key}')
        self.assertEqual(c.post('/api/ops/user-roles/resolve', {'token': 'x'}, format='json').status_code, 403)


class SeedCommandTest(TestCase):
    def _csv(self, rows):
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(['id', 'employee_id', 'is_staff', 'is_ops_team', 'full_name', 'email', 'registration_status', 'active'])
        w.writerows(rows)
        fd, path = tempfile.mkstemp(suffix='.csv')
        with os.fdopen(fd, 'w') as fh:
            fh.write(buf.getvalue())
        self.addCleanup(os.remove, path)
        return path

    def test_preview_writes_nothing_and_apply_seeds(self):
        path = self._csv([
            ['1', '', 't', 'f', 'A', 'a@x', 'ACTIVE', 't'],
            ['2', '5', 't', 't', 'B', 'b@x', 'ACTIVE', 't'],
            ['3', '', 'f', 't', 'C', 'c@x', 'ACTIVE', 't'],
            ['4', '', 'f', 't', 'D', 'd@x', 'INACTIVE', 'f'],
            ['5', '', 'f', 'f', 'E', 'e@x', 'ACTIVE', 't'],
        ])
        call_command('seed_user_roles', path, admins='1', stdout=io.StringIO())
        self.assertEqual(UserRole.objects.count(), 0)
        call_command('seed_user_roles', path, admins='1', apply=True, stdout=io.StringIO())
        got = dict(UserRole.objects.values_list('pia_user_id', 'role'))
        self.assertEqual(got, {'1': 'admin', '2': 'ops', '3': 'ops'})

    def test_admin_must_be_in_the_list(self):
        path = self._csv([['1', '', 't', 'f', 'A', 'a@x', 'ACTIVE', 't']])
        with self.assertRaises(CommandError):
            call_command('seed_user_roles', path, admins='9', stdout=io.StringIO())
