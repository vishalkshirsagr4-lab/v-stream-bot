function chooseButtonStyle(button) {
  if (!button || typeof button !== "object" || !button.text || button.style) return button;

  const action = String(button.text).toLowerCase();
  let style = "primary";

  if (/\b(reject|delete|remove|cancel|block|revoke|deactivate|permanent|stop)\b/.test(action)) {
    style = "danger";
  } else if (/\b(approve|confirm|watch|play|trial|paid|submit|activate|success|verify|help|support)\b/.test(action)) {
    style = "success";
  }

  return { ...button, style };
}

function styleReplyMarkup(replyMarkup) {
  if (!replyMarkup || typeof replyMarkup !== "object") return replyMarkup;

  const styled = { ...replyMarkup };

  if (Array.isArray(replyMarkup.inline_keyboard)) {
    styled.inline_keyboard = replyMarkup.inline_keyboard.map(row =>
      row.map(chooseButtonStyle)
    );
  }

  // These are the persistent buttons displayed below the chat input field.
  if (Array.isArray(replyMarkup.keyboard)) {
    styled.keyboard = replyMarkup.keyboard.map(row =>
      row.map(chooseButtonStyle)
    );
  }

  return styled;
}

async function scheduleAutoDelete(env, method, payload, result) {
  // Track every outgoing bot message, not just video deliveries.
  // Telegram sendMediaGroup returns an array; other send/copy/forward methods return one Message.
  if (!env.DB || !payload || payload.chat_id == null || !result) return;
  const messageMethods = /^(sendMessage|sendPhoto|sendVideo|sendAnimation|sendDocument|sendAudio|sendVoice|sendVideoNote|sendSticker|sendLocation|sendVenue|sendContact|sendPoll|sendDice|sendGame|copyMessage|forwardMessage)$/;
  if (method === "sendMediaGroup") {
    const messages = Array.isArray(result) ? result : [];
    for (const message of messages) await scheduleOne(env, payload.chat_id, message);
    return;
  }
  if (!messageMethods.test(method)) return;
  // Channel copies are the permanent course library. Only copies sent to private
  // member chats should enter the existing two-hour auto-delete queue.
  if (method === "copyMessage" && String(payload.chat_id).startsWith("-100")) return;
  await scheduleOne(env, payload.chat_id, result);
}

async function scheduleOne(env, chatId, message) {
  if (!message || !message.message_id) return;
  try {
    await env.DB.prepare(
      "INSERT INTO scheduled_message_deletions(chat_id,message_id,delete_at) VALUES (?,?,datetime('now','+2 hours')) " +
      "ON CONFLICT(chat_id,message_id) DO UPDATE SET delete_at=excluded.delete_at"
    ).bind(String(chatId), message.message_id).run();
  } catch (error) {
    // Sending should still succeed even if the cleanup queue is temporarily unavailable.
    console.error("Could not schedule automatic message deletion:", error);
  }
}

export async function telegramCall(env, method, payload) {
  if (!env.BOT_TOKEN) throw new Error("BOT_TOKEN is not configured");

  // Apply consistent styles to both inline buttons and reply-keyboard buttons.
  // Only presentation metadata changes; button text and actions remain untouched.
  const styledPayload = payload && payload.reply_markup
    ? { ...payload, reply_markup: styleReplyMarkup(payload.reply_markup) }
    : payload;

  const response = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(styledPayload)
  });
  const data = await response.json();
  if (!response.ok || !data.ok) {
    const error = new Error("Telegram " + method + " failed: " + (data.description || response.status));
    error.retryAfter = data.parameters && data.parameters.retry_after;
    throw error;
  }
  await scheduleAutoDelete(env, method, styledPayload, data.result);
  return data.result;
}

export function sendMessage(env, chatId, text, extra = {}) {
  return telegramCall(env, "sendMessage", { chat_id: chatId, text, ...extra });
}

export function sendVideo(env, chatId, fileId, caption = "", protectContent = false, extra = {}) {
  return telegramCall(env, "sendVideo", {
    chat_id: chatId,
    video: fileId,
    caption: String(caption).slice(0, 900),
    supports_streaming: true,
    protect_content: Boolean(protectContent),
    ...extra
  });
}

export function answerCallbackQuery(env, callbackId, text) {
  return telegramCall(env, "answerCallbackQuery", {
    callback_query_id: callbackId,
    text: text || "",
    show_alert: false
  });
}
