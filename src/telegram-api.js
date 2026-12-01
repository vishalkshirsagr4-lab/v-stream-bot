function styleInlineKeyboard(replyMarkup) {
  if (!replyMarkup || !Array.isArray(replyMarkup.inline_keyboard)) return replyMarkup;

  return {
    ...replyMarkup,
    inline_keyboard: replyMarkup.inline_keyboard.map(row =>
      row.map(button => {
        if (!button || typeof button !== "object" || !button.text || button.style) return button;

        const action = (String(button.text) + " " + String(button.callback_data || "")).toLowerCase();
        let style = "primary";

        if (/\b(reject|delete|remove|cancel|block|revoke|deactivate|permanent)\b/.test(action)) {
          style = "danger";
        } else if (/\b(approve|confirm|watch|play|trial|paid|submit|activate|success|verify)\b/.test(action)) {
          style = "success";
        }

        return { ...button, style };
      })
    )
  };
}

export async function telegramCall(env, method, payload) {
  if (!env.BOT_TOKEN) throw new Error("BOT_TOKEN is not configured");

  // Apply consistent Telegram inline-button styles centrally so every member,
  // payment and admin screen gets the same treatment without changing callbacks.
  const styledPayload = payload && payload.reply_markup
    ? { ...payload, reply_markup: styleInlineKeyboard(payload.reply_markup) }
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
