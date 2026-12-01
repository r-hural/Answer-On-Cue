"""document kind: a book or an imported set of questions and answers

Revision ID: 0017_document_kind
Revises: 0016_content_languages
Create Date: 2026-11-30
"""

import sqlalchemy as sa
from alembic import op

revision = "0017_document_kind"
down_revision = "0016_content_languages"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Every document stored before this revision is a book.
    with op.batch_alter_table("document", recreate="never") as batch:
        batch.add_column(
            sa.Column("kind", sa.String(length=8), nullable=False, server_default="book")
        )


def downgrade() -> None:
    with op.batch_alter_table("document", recreate="never") as batch:
        batch.drop_column("kind")
