"""Remote push notification relay via the Expo Push API."""

import asyncio
import logging
import os

import httpx

from . import records

logger = logging.getLogger(__name__)
EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"


def _expo_push_url() -> str:
    return (os.environ.get("EXPO_PUSH_URL") or EXPO_PUSH_URL).strip()


async def send_push_notifications(
    title: str,
    body: str,
    data: dict | None = None,
) -> dict:
    """Send one notification payload to every registered Expo push device token."""
    tokens = [item["token"] for item in records.list_push_tokens() if item.get("token")]
    if not tokens:
        return {"sent": 0, "removed": 0}

    messages = [
        {
            "to": token,
            "title": title,
            "body": body,
            "sound": "default",
            "priority": "high",
            "channelId": "brainwash-reels",
            **({"data": data} if data else {}),
        }
        for token in tokens
    ]
    headers = {
        "Accept": "application/json",
        "Accept-Encoding": "gzip, deflate",
        "Content-Type": "application/json",
    }
    access_token = (os.environ.get("EXPO_ACCESS_TOKEN") or "").strip()
    if access_token:
        headers["Authorization"] = f"Bearer {access_token}"

    sent = 0
    removed = 0
    async with httpx.AsyncClient(timeout=15) as client:
        for i in range(0, len(messages), 100):
            batch = messages[i : i + 100]
            response = await client.post(_expo_push_url(), headers=headers, json=batch)
            response.raise_for_status()
            payload = response.json()
            tickets = payload.get("data") or []
            if isinstance(tickets, dict):
                tickets = [tickets]
            for msg, ticket in zip(batch, tickets):
                if ticket.get("status") == "ok":
                    sent += 1
                elif (ticket.get("details") or {}).get("error") == "DeviceNotRegistered":
                    records.delete_push_token(msg["to"])
                    removed += 1
    return {"sent": sent, "removed": removed}


async def _safe_send(title: str, body: str, data: dict | None = None) -> None:
    try:
        await send_push_notifications(title, body, data)
    except Exception as exc:
        logger.debug("Expo push relay skipped (%s)", exc)


def schedule_push(title: str, body: str, data: dict | None = None) -> None:
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    loop.create_task(_safe_send(title, body, data))
