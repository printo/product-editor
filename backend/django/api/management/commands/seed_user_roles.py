"""Seed UserRole once from a list of who holds PIA's ticks today.

    manage.py seed_user_roles people.csv --admins 1704,88          # preview
    manage.py seed_user_roles people.csv --admins 1704,88 --apply  # write

The CSV needs the columns id, is_staff, is_ops_team (t/f or true/false) and may
carry employee_id, full_name, email, registration_status, active. Everyone who
holds either tick and is active becomes Ops, except the ids named in --admins,
who become Admin. Run it once, before PIA changes how its ticks are given.
"""
import csv

from django.core.management.base import BaseCommand, CommandError

from api.models import UserRole

_TRUE = {'t', 'true', '1', 'yes'}


def _flag(value) -> bool:
    return str(value or '').strip().lower() in _TRUE


class Command(BaseCommand):
    help = "Seed UserRole from a CSV of current PIA tick holders (dry run unless --apply)."

    def add_arguments(self, parser):
        parser.add_argument('csv_path')
        parser.add_argument('--admins', required=True, help="Comma-separated PIA ids who become Admin.")
        parser.add_argument('--apply', action='store_true')

    def handle(self, *args, csv_path, admins, apply, **opts):
        admin_ids = {a.strip() for a in admins.split(',') if a.strip()}
        with open(csv_path, newline='', encoding='utf-8') as fh:
            rows = list(csv.DictReader(fh))
        holders = [r for r in rows if _flag(r.get('is_staff')) or _flag(r.get('is_ops_team'))]
        ids = {r['id'].strip() for r in holders}
        missing = admin_ids - ids
        if not admin_ids or missing:
            raise CommandError(f"--admins must name people in the list; not found: {sorted(missing) or 'none given'}")

        planned, skipped = [], []
        for r in holders:
            inactive = (r.get('registration_status') or 'ACTIVE').strip().upper() != 'ACTIVE' or \
                (r.get('active') not in (None, '') and not _flag(r.get('active')))
            if inactive:
                skipped.append(r)
                continue
            role = UserRole.ADMIN if r['id'].strip() in admin_ids else UserRole.OPS
            planned.append((r, role))

        for r, role in sorted(planned, key=lambda p: (p[1], int(p[0]['id']))):
            self.stdout.write(f"{role:<6} {r['id']:>5}  {(r.get('full_name') or '').strip():<28} {r.get('email', '')}")
        for r in skipped:
            self.stdout.write(f"skip   {r['id']:>5}  inactive")
        self.stdout.write(f"{sum(1 for _, x in planned if x == UserRole.ADMIN)} admin, "
                          f"{sum(1 for _, x in planned if x == UserRole.OPS)} ops, {len(skipped)} skipped.")
        if not apply:
            self.stdout.write("Preview only. Add --apply to write.")
            return
        # Admins first, so demoting never meets an empty admin list.
        for r, role in sorted(planned, key=lambda p: p[1] != UserRole.ADMIN):
            UserRole.objects.update_or_create(
                pia_user_id=r['id'].strip(),
                defaults={'role': role, 'employee_id': (r.get('employee_id') or '').strip(),
                          'name': (r.get('full_name') or '').strip(), 'email': (r.get('email') or '').strip()},
            )
        self.stdout.write("Applied.")
