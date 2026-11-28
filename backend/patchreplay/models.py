"""PatchReplay records share Darwin's database without mixing evidence streams."""

from datetime import datetime

from sqlalchemy import ForeignKey, JSON
from sqlalchemy.orm import Mapped, mapped_column

from backend.models import Base, utcnow


class PatchCampaign(Base):
    __tablename__ = "patch_campaigns"

    id: Mapped[str] = mapped_column(primary_key=True)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    status: Mapped[str]
    active_slot: Mapped[int | None] = mapped_column(unique=True)
    plan: Mapped[dict] = mapped_column(JSON)
    historical: Mapped[dict] = mapped_column(JSON, default=dict)
    experiment: Mapped[dict | None] = mapped_column(JSON)
    review: Mapped[dict | None] = mapped_column(JSON)
    reason: Mapped[str | None]


class PatchAttempt(Base):
    __tablename__ = "patch_attempts"

    id: Mapped[str] = mapped_column(primary_key=True)
    campaign_id: Mapped[str] = mapped_column(ForeignKey("patch_campaigns.id"), index=True)
    split: Mapped[str]
    ordinal: Mapped[int]
    case_id: Mapped[str]
    strategy: Mapped[str | None]
    variant: Mapped[str | None]
    result: Mapped[dict | None] = mapped_column(JSON)
