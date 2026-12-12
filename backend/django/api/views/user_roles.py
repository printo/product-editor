"""POST /api/ops/user-roles/resolve: the sign-in's one question about a person.

The Next.js server sends the PIA access token it just got; we ask PIA's
token-verify who that is (and whether they are still active) and answer with
this app's own role for that PIA user id. The id comes from PIA's answer, never
from the caller, so one person's token cannot ask for another's role.
"""
import logging

from drf_spectacular.utils import OpenApiResponse, extend_schema, inline_serializer
from rest_framework import serializers as drf_serializers
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from services.user_roles import EDITOR, PiaUnavailable, role_for, verify_pia_token

from ..permissions import IsOpsTeam
from .calendar_assets import OPS_WRITE_AUTH, _OPS_GATE_RESPONSES

logger = logging.getLogger(__name__)


class UserRoleResolveView(APIView):
    permission_classes = [IsOpsTeam]

    @extend_schema(
        tags=["ops"],
        summary="Resolve a signed-in person's role",
        description=(
            "Takes a PIA access token, asks PIA who it belongs to and whether the "
            "account is active, and returns this app's role for that PIA user id: "
            "`admin`, `ops`, or `editor` (no row). `active` is false when PIA "
            "refuses the token or the account is switched off. 503 when PIA "
            "cannot be asked."
        ),
        request=inline_serializer(name="UserRoleResolve", fields={'token': drf_serializers.CharField()}),
        responses={
            200: inline_serializer(name="UserRoleResolved", fields={
                'active': drf_serializers.BooleanField(),
                'pia_user_id': drf_serializers.CharField(allow_null=True),
                'role': drf_serializers.CharField(),
            }),
            400: OpenApiResponse(description="No token."),
            503: OpenApiResponse(description="PIA could not be reached."),
            **_OPS_GATE_RESPONSES,
        },
        auth=OPS_WRITE_AUTH,
    )
    def post(self, request):
        token = request.data.get('token') if hasattr(request.data, 'get') else None
        if not isinstance(token, str) or not token.strip():
            return Response({'detail': 'token is required.'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            who = verify_pia_token(token.strip())
        except PiaUnavailable as exc:
            logger.warning("Role lookup: PIA token-verify unavailable (%s)", exc)
            return Response({'detail': 'PIA unavailable.'}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        if who is None:
            return Response({'active': False, 'pia_user_id': None, 'role': EDITOR})
        return Response({
            'active': True,
            'pia_user_id': who['pia_user_id'],
            'role': role_for(who['pia_user_id']),
        })
