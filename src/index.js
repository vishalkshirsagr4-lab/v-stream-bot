import { handleMessage, handleCallback, handleChannelPost } from "./telegram.js";
import { sendMessage, answerCallbackQuery } from "./telegram-api.js";
import { processBroadcasts } from "./broadcast.js";
import { processExpiredVideoMessages } from "./video-cleanup.js";

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function dispatchUpdate(update, env) {
  const message = update.message || update.channel_post;
  console.log("Telegram update received:", {
    type: update.channel_post ? "channel_post" : update.message ? "message" : update.callback_query ? "callback_query" : "unknown",
    chatType: message && message.chat ? message.chat.type : null,
    hasFrom: Boolean(message && message.from),
    hasText: Boolean(message && typeof message.text === "string")
  });

  if (update.channel_post) {
    await handleChannelPost(update.channel_post, env);
  } else if (update.message) {
    await handleMessage(update.message, env);
  } else if (update.callback_query) {
    await handleCallback(update.callback_query, env);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true, service: "v-stream-bot", database: Boolean(env.DB) });
    }

    // Owner-triggered webhook repair. Uses the existing webhook secret as the
    // authorization value; never exposes the bot token or secret in the response.
    if (request.method === "POST" && url.pathname === "/setup-webhook") {
      const supplied = request.headers.get("X-Bot-Setup-Secret") || "";
      if (!env.BOT_WEBHOOK_SECRET || !constantTimeEqual(supplied, env.BOT_WEBHOOK_SECRET)) {
        return new Response("Unauthorized", { status: 401 });
      }
      try {
        const result = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/setWebhook", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            url: url.origin + "/webhook/telegram",
            secret_token: env.BOT_WEBHOOK_SECRET,
            allowed_updates: ["message", "callback_query", "channel_post"],
            drop_pending_updates: false
          })
        });
        const data = await result.json();
        if (!result.ok || !data.ok) {
          console.error("Webhook repair failed:", data.description || result.status);
          return Response.json({ ok: false, error: data.description || "Telegram rejected setWebhook" }, { status: 502 });
        }
        return Response.json({ ok: true, webhook_url: url.origin + "/webhook/telegram", allowed_updates: ["message", "callback_query", "channel_post"] });
      } catch (error) {
        console.error("Webhook repair request failed:", error);
        return Response.json({ ok: false, error: "Could not contact Telegram" }, { status: 502 });
      }
    }

    if (request.method === "POST" && url.pathname === "/webhook/telegram") {
      const supplied = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
      if (!env.BOT_WEBHOOK_SECRET || !constantTimeEqual(supplied, env.BOT_WEBHOOK_SECRET)) {
        return new Response("Unauthorized", { status: 401 });
      }
      let update;
      try {
        update = await request.json();
      } catch {
        return new Response("Invalid JSON", { status: 400 });
      }
      try {
        // Finish processing before acknowledging the webhook so transient errors can be retried by Telegram.
        await dispatchUpdate(update, env);
        return Response.json({ ok: true });
      } catch (error) {
        console.error("Telegram update processing failed:", error && error.stack ? error.stack : error);
        // Do not leave users with a permanently spinning button or a silent command failure.
        const callback = update && update.callback_query;
        const incoming = update && update.message;
        const chatId = callback && callback.message && callback.message.chat
          ? callback.message.chat.id
          : incoming && incoming.chat ? incoming.chat.id : null;
        if (callback && callback.id) {
          try { await answerCallbackQuery(env, callback.id, "This action failed. Please try again."); }
          catch (ackError) { console.error("Callback failure acknowledgement failed:", ackError); }
        }
        if (chatId) {
          try {
            await sendMessage(env, chatId,
              "⚠️ I couldn't complete that request because of a temporary bot error. Please try again shortly.");
          } catch (replyError) {
            console.error("Could not send command error to user:", replyError);
          }
        }
        // Acknowledge the update after recording the failure; avoid endless Telegram retries.
        return Response.json({ ok: true, handled: false });
      }
    }

    return new Response("Not found", { status: 404 });
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(Promise.all([processBroadcasts(env), processExpiredVideoMessages(env)]));
  }
};
