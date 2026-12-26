"""add_performance_indexes_and_constraints

Revision ID: a1b2c3d4e5f6
Revises: 8573c058085e
Create Date: 2026-12-26 04:45:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'a1b2c3d4e5f6'
down_revision: Union[str, Sequence[str], None] = '8573c058085e'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


INDEX_DEFINITIONS = [
    (
        "ix_signup_otp_uid_created_at",
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_signup_otp_uid_created_at '
        'ON "signupOtp" (uid, created_at DESC)',
    ),
    (
        "ix_forgot_password_otp_uid_created_at",
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_forgot_password_otp_uid_created_at '
        'ON "forgotPasswordOtp" (uid, created_at DESC)',
    ),
    (
        "ix_notes_uid_updated_active",
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_notes_uid_updated_active '
        'ON notes (uid, updated_at DESC) WHERE deleted_at IS NULL',
    ),
    (
        "ix_notes_uid_category_updated_active",
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_notes_uid_category_updated_active '
        'ON notes (uid, category, updated_at DESC) WHERE deleted_at IS NULL',
    ),
    (
        "ix_notes_uid_deleted",
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_notes_uid_deleted '
        'ON notes (uid, deleted_at DESC) WHERE deleted_at IS NOT NULL',
    ),
    (
        "ix_notes_public_sitemap",
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_notes_public_sitemap '
        'ON notes (updated_at DESC, share_token) WHERE is_public = true AND deleted_at IS NULL',
    ),
    (
        "ix_forms_uid_updated_active",
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_forms_uid_updated_active '
        'ON forms (uid, updated_at DESC) WHERE deleted_at IS NULL',
    ),
    (
        "ix_forms_uid_deleted",
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_forms_uid_deleted '
        'ON forms (uid, deleted_at DESC) WHERE deleted_at IS NOT NULL',
    ),
    (
        "ix_form_fields_form_id_order",
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_form_fields_form_id_order '
        'ON form_fields (form_id, "order")',
    ),
    (
        "ix_form_responses_form_id_submitted_id",
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_form_responses_form_id_submitted_id '
        'ON form_responses (form_id, submitted_at DESC, id)',
    ),
    (
        "uq_form_answers_response_field",
        'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_form_answers_response_field '
        'ON form_answers (response_id, field_id)',
    ),
]


def upgrade() -> None:
    """Add composite/partial indexes and unique constraint on form_answers."""
    # Deduplicate any pre-existing duplicate (response_id, field_id) rows before unique index
    op.execute(
        sa.text(
            """
            DELETE FROM form_answers a
            USING form_answers b
            WHERE a.ctid < b.ctid
              AND a.response_id = b.response_id
              AND a.field_id = b.field_id
            """
        )
    )

    # CREATE INDEX CONCURRENTLY cannot run inside a transaction block in PostgreSQL
    with op.get_context().autocommit_block():
        for _name, ddl in INDEX_DEFINITIONS:
            op.execute(sa.text(ddl))


def downgrade() -> None:
    """Drop composite/partial indexes created in upgrade."""
    with op.get_context().autocommit_block():
        for name, _ddl in reversed(INDEX_DEFINITIONS):
            op.execute(sa.text(f"DROP INDEX CONCURRENTLY IF EXISTS {name}"))
