"""add_form_image_upload

Revision ID: b2c3d4e5f6a7
Revises: a1b2c3d4e5f6
Create Date: 2026-12-26 06:30:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = 'b2c3d4e5f6a7'
down_revision: Union[str, Sequence[str], None] = 'a1b2c3d4e5f6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    # ALTER TYPE ... ADD VALUE cannot run inside a transaction block in PostgreSQL.
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE formfieldtype ADD VALUE IF NOT EXISTS 'IMAGE_UPLOAD'")

    op.add_column(
        'form_fields',
        sa.Column('image_config', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )

    op.create_table(
        'form_media_upload',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('form_id', sa.UUID(), nullable=False),
        sa.Column('field_id', sa.UUID(), nullable=False),
        sa.Column('owner_uid', sa.UUID(), nullable=False),
        sa.Column('response_id', sa.UUID(), nullable=True),
        sa.Column('cloudinary_public_id', sa.String(), nullable=False),
        sa.Column('url', sa.String(), nullable=False),
        sa.Column('thumbnail_url', sa.String(), nullable=False),
        sa.Column('original_filename', sa.String(), nullable=False, server_default='image'),
        sa.Column('size_bytes', sa.Integer(), nullable=False),
        sa.Column('width', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('height', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('format', sa.String(), nullable=False, server_default=''),
        sa.Column('claim_token', sa.String(), nullable=False),
        sa.Column('status', sa.String(), nullable=False, server_default='pending'),
        sa.Column('created_at', postgresql.TIMESTAMP(timezone=True), nullable=False),
        sa.Column('expires_at', postgresql.TIMESTAMP(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(['form_id'], ['forms.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['field_id'], ['form_fields.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['owner_uid'], ['users.uid'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['response_id'], ['form_responses.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_form_media_upload_form_id', 'form_media_upload', ['form_id'])
    op.create_index('ix_form_media_upload_field_id', 'form_media_upload', ['field_id'])
    op.create_index('ix_form_media_upload_owner_uid', 'form_media_upload', ['owner_uid'])
    op.create_index('ix_form_media_upload_response_id', 'form_media_upload', ['response_id'])
    op.create_index(
        'ix_form_media_upload_cloudinary_public_id',
        'form_media_upload',
        ['cloudinary_public_id'],
        unique=True,
    )
    op.create_index(
        'ix_form_media_upload_pending_expires',
        'form_media_upload',
        ['expires_at'],
        postgresql_where=sa.text("status = 'pending'"),
    )
    op.create_index(
        'ix_form_media_upload_form_field_attached',
        'form_media_upload',
        ['form_id', 'field_id', sa.text('created_at DESC')],
        postgresql_where=sa.text("status = 'attached'"),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index('ix_form_media_upload_form_field_attached', table_name='form_media_upload')
    op.drop_index('ix_form_media_upload_pending_expires', table_name='form_media_upload')
    op.drop_index('ix_form_media_upload_cloudinary_public_id', table_name='form_media_upload')
    op.drop_index('ix_form_media_upload_response_id', table_name='form_media_upload')
    op.drop_index('ix_form_media_upload_owner_uid', table_name='form_media_upload')
    op.drop_index('ix_form_media_upload_field_id', table_name='form_media_upload')
    op.drop_index('ix_form_media_upload_form_id', table_name='form_media_upload')
    op.drop_table('form_media_upload')
    op.drop_column('form_fields', 'image_config')
    # PostgreSQL does not support removing values from an ENUM type cleanly.
