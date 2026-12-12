"""Who is an Admin or Ops in this app, and whether PIA still says they are active.

PIA signs people in and says whether an account is switched off; the role comes
from the `UserRole` table, keyed by PIA's user `id`. No row means Editor.
"""
import logging
import os

import requests

logger = logging.getLogger(__name__)

EDITOR = 'editor'
_PIA_TIMEOUT = (2, 5)


class PiaUnavailable(Exception):
    """PIA did not give a usable answer (timeout, network, 5xx)."""


def verify_pia_token(token: str):
    """Ask PIA's token-verify who this token belongs to.

    Returns `{'pia_user_id': str}` for an active account, or None when PIA
    refuses the token or the account is switched off. Raises PiaUnavailable on
    an outage so the caller can tell "refused" from "could not ask".
    """
    base = os.getenv('PIA_API_BASE_URL', 'https://pia.printo.in/api/v1')
    try:
        # Named client: PIA's firewall answered 403 to a default library User-Agent.
        resp = requests.post(f"{base}/auth/token-verify/", json={'token': token}, timeout=_PIA_TIMEOUT,
                             headers={'User-Agent': 'product-editor'})
    except requests.RequestException as exc:
        raise PiaUnavailable(type(exc).__name__) from exc
    try:
        data = resp.json()
    except ValueError as exc:
        # A firewall's HTML block page lands here: not PIA refusing the person.
        raise PiaUnavailable(f"status {resp.status_code}, not JSON") from exc
    if resp.status_code in (400, 401, 403):
        return None
    if resp.status_code != 200:
        raise PiaUnavailable(f"status {resp.status_code}")
    status = data.get('registration_status')
    if status and str(status).strip().upper() != 'ACTIVE':
        return None
    pia_id = data.get('id') or data.get('user_id')
    if pia_id in (None, ''):
        raise PiaUnavailable('reply has no id')
    return {'pia_user_id': str(pia_id)}


def role_for(pia_user_id: str) -> str:
    from api.models import UserRole
    row = UserRole.objects.filter(pia_user_id=str(pia_user_id)).only('role').first()
    return row.role if row else EDITOR
