import { sendMessage, sendVideo, answerCallbackQuery, telegramCall } from "./telegram-api.js";
import { upsertUser, getUser, getActiveSubscription, listPlans, getRandomVideo } from "./db.js";
import { createManualPaymentRequest, submitManualUtr } from "./payments.js";
import { handleAdminCommand, handleAdminMessage, setChatCommands, isAdmin } from "./admin.js";
import { handlePaymentReviewCallback } from "./manual-payment-admin.js";
import { handleAdminExtraCallback } from "./admin-extra.js";
import { handleCourseAdminCallback } from "./course-admin.js";
import { sendCourseList, handleCourseMemberCallback, handleCourseMemberText, handleCourseChannelPost } from "./course-member.js";
import { DEVELOPER_USERNAME, SUPPORT_HTML, SUPPORT_BUTTON } from "./support.js";

const HELP_TEXT =
  "<b>🎬 𝗩-𝗦𝗧𝗥𝗘𝗔𝗠 · 𝗛𝗘𝗟𝗣 𝗖𝗘𝗡𝗧𝗘𝗥</b>\n\n" +
  "<blockquote>🎁 <b>Trial Videos</b> — Watch up to five free videos.\n" +
  "💳 <b>Subscription</b> — Explore available subscription options.\n" +
  "🎲 <b>Random Video</b> — Available with an active subscription.\n" +
  "👑 <b>My Subscription</b> — Check your active plan and expiry.</blockquote>\n\n" +
  "<b>⌨️ 𝗖𝗢𝗠𝗠𝗔𝗡𝗗𝗦</b>\n" +
  "<code>/start</code> — Open the welcome menu\n" +
  "<code>/help</code> — Show this help\n" +
  "<code>/commands</code> — Show member commands\n" +
  "<code>/utr REQUEST_ID UTR_NUMBER</code> — Submit your UPI reference\n\n" +
  "<blockquote>🔐 Never share your UPI PIN, OTP or banking password.\n" +
  "👨‍💻 <b>Developer Support</b> — <a href=\"https://t.me/Name_8861\">@Name_8861</a></blockquote>\n\n" +
  "<i>Administrator commands are available to authorized admins only.</i>";

function trialLimit(env) {
  const n = Number(env.TRIAL_VIDEO_LIMIT || 5);
  return Number.isInteger(n) && n > 0 && n <= 20 ? n : 5;
}

function welcomeMarkup(env) {
  const keyboard = [
    [{ text: "📦 Choose Plan", callback_data: "member:courses" }, { text: "❓ Help", callback_data: "help" }]
  ];
  const developerUsername = String(env.DEVELOPER_USERNAME || DEVELOPER_USERNAME).trim().replace(/^@/, "");
  keyboard.push([{ text: "👨‍💻 Contact Developer", url: "https://t.me/" + encodeURIComponent(developerUsername) }]);
  return { inline_keyboard: keyboard };
}

function backHomeMarkup(env) {
  return { reply_markup: { inline_keyboard: [[{ text: "⬅️ Back to Main Menu", callback_data: "back:home" }]] } };
}

function backPlansMarkup() {
  return { reply_markup: { inline_keyboard: [[{ text: "⬅️ Back to subscription options", callback_data: "back:plans" }]] } };
}

async function replaceCallbackMessage(env, query, text, extra = {}) {
  const chatId = query.message?.chat?.id;
  const messageId = query.message?.message_id;
  if (chatId && messageId) {
    try {
      await telegramCall(env, "editMessageText", {
        chat_id: chatId,
        message_id: messageId,
        text,
        ...(extra.parse_mode ? { parse_mode: extra.parse_mode } : {}),
        ...(extra.reply_markup ? { reply_markup: extra.reply_markup } : {})
      });
      return;
    } catch (error) {
      if (String(error.message || error).toLowerCase().includes("message is not modified")) return;
      try { await telegramCall(env, "deleteMessage", { chat_id: chatId, message_id: messageId }); } catch {}
    }
  }
  return sendMessage(env, chatId, text, extra);
}

function replyKeyboard() {
  return {
    keyboard: [
      [{ text: "🎲 Random Video" }, { text: "👑 My Subscription" }],
      [{ text: "🎁 Trial Videos" }, { text: "💳 Subscription" }],
      [{ text: "📦 Choose Plan" }, { text: "❓ Help" }]
    ],
    resize_keyboard: true,
    is_persistent: true
  };
}

async function sendWelcome(env, chatId) {
  const saved = await env.DB.prepare(
    "SELECT media_type, media_file_id, welcome_text FROM welcome_settings WHERE id=1"
  ).first();
  const welcomeText = saved && saved.welcome_text
    ? saved.welcome_text
    : "🎬 Welcome to V-Stream!\n\nChoose a plan to explore its video library and subscription options.";
  const markup = { reply_markup: welcomeMarkup(env) };
  if (saved && saved.media_file_id) {
    const method = saved.media_type === "photo" ? "sendPhoto" : saved.media_type === "animation" ? "sendAnimation" : "sendVideo";
    const field = saved.media_type === "photo" ? "photo" : saved.media_type === "animation" ? "animation" : "video";
    const payload = { chat_id: chatId, [field]: saved.media_file_id };
    if (welcomeText.length <= 1024) { payload.caption = welcomeText; payload.reply_markup = markup.reply_markup; }
    try { await telegramCall(env, method, payload); }
    catch (error) { console.error("Welcome media could not be sent; falling back to text:", error); await sendMessage(env, chatId, welcomeText, markup); }
  } else {
    await sendMessage(env, chatId, welcomeText, markup);
  }
  await sendMessage(env, chatId, "📋 Select a plan to continue.", { reply_markup: replyKeyboard() });
  return sendCourseList(env, chatId);
}

export async function handleMessage(message, env) {
  if (!message.from || !message.chat || message.chat.type !== "private") return;
  const chatId = message.chat.id;
  const userId = String(message.from.id);
  await upsertUser(env.DB, message.from, trialLimit(env));

  const blocked = await env.DB.prepare("SELECT is_blocked FROM users WHERE telegram_id=?").bind(userId).first();
  if (blocked && blocked.is_blocked) return;

  if (await handleAdminMessage(message, env)) return;

  const text = (message.text || "").trim();
  if (text.startsWith("/")) {
    const parts = text.split(/\s+/);
    const command = parts[0].split("@")[0].toLowerCase();
    const args = parts.slice(1);
    if (command === "/start") {
      try { await setChatCommands(env, chatId, isAdmin(userId, env)); }
      catch (error) { console.error("Could not set chat command menu:", error); }
      return sendWelcome(env, chatId);
    }
    if (command === "/help" || command === "/commands") return sendMessage(env, chatId, HELP_TEXT, { parse_mode: "HTML", reply_markup: { inline_keyboard: [[SUPPORT_BUTTON], [{ text: "⬅️ Back to Main Menu", callback_data: "back:home" }]] } });
    if (command === "/utr") return submitManualUtr(env, userId, args[0], args[1], chatId);
    if (await handleAdminCommand(message, env, command, args, text)) return;
    return sendMessage(env, chatId, "Unknown command. Send /help for available options.");
  }

  if (/^[A-Z0-9]{8,30}$/i.test(text)) {
    const sessions = await env.DB.prepare(
      "SELECT s.payment_id, p.plan_name, p.amount_paise " +
      "FROM payment_utr_sessions_multi s JOIN payments p ON p.id=s.payment_id " +
      "WHERE s.telegram_id=? AND p.telegram_id=? AND p.status='awaiting_payment' AND p.utr IS NULL " +
      "ORDER BY s.updated_at DESC"
    ).bind(userId, userId).all();
    const pendingSessions = sessions.results || [];
    if (pendingSessions.length === 1) {
      return submitManualUtr(env, userId, String(pendingSessions[0].payment_id), text, chatId);
    }
    if (pendingSessions.length > 1) {
      const requestLines = pendingSessions.map((request) =>
        "• Request #" + request.payment_id + " — " + String(request.plan_name || "Plan") +
        " · ₹" + (Number(request.amount_paise || 0) / 100).toFixed(2)
      ).join("\\n");
      return sendMessage(env, chatId,
        "You have multiple active payment requests. Choose the matching Request ID shown on the payment QR:\\n\\n" +
        requestLines +
        "\\n\\nThen send:\\n<code>/utr REQUEST_ID " + text.toUpperCase() + "</code>\\n" +
        "Example: <code>/utr " + pendingSessions[0].payment_id + " " + text.toUpperCase() + "</code>\\n\\n" +
        "💬 Need help? Contact @Name_8861",
        { parse_mode: "HTML" });
    }
  }

  if (await handleCourseMemberText(message, env)) return;
  if (text === "🎲 Random Video") return deliverRandom(env, chatId, userId);
  if (text === "👑 My Subscription") return showSubscription(env, chatId, userId);
  if (text === "🎁 Trial Videos") return deliverTrial(env, chatId, userId);
  if (text === "💳 Subscription") return showPlans(env, chatId);
  if (text === "❓ Help") return sendMessage(env, chatId, HELP_TEXT, { parse_mode: "HTML", reply_markup: { inline_keyboard: [[SUPPORT_BUTTON], [{ text: "⬅️ Back to Main Menu", callback_data: "back:home" }]] } });
}

export async function handleCallback(query, env) {
  if (await handlePaymentReviewCallback(query, env)) return;
  if (await handleCourseAdminCallback(query, env)) { await answerCallbackQuery(env, query.id); return; }
  const chatId = query.message && query.message.chat && query.message.chat.id;
  const userId = query.from && String(query.from.id);
  if (!chatId || !userId) return;
  await upsertUser(env.DB, query.from, trialLimit(env));
  const memberAction = String(query.data || "").startsWith("member:") || ["trial","plans","random","back:plans"].includes(String(query.data || "")) || String(query.data || "").startsWith("buy:");
  await answerCallbackQuery(env, query.id, memberAction ? "⏳ Loading..." : undefined);
  const user = await getUser(env.DB, userId);
  if (user && user.is_blocked) return sendMessage(env, chatId, "Your access to this bot is disabled.");
  if (await handleCourseMemberCallback(query, env)) return;
  if (await handleAdminExtraCallback(query, env)) return;

  if (query.data === "back:home") {
    try { await telegramCall(env, "deleteMessage", { chat_id: chatId, message_id: query.message.message_id }); } catch {}
    return sendWelcome(env, chatId);
  }
  if (query.data === "help") return replaceCallbackMessage(env, query, HELP_TEXT, { parse_mode: "HTML", reply_markup: { inline_keyboard: [[SUPPORT_BUTTON], [{ text: "⬅️ Back to Main Menu", callback_data: "back:home" }]] } });
  if (query.data && query.data.startsWith("paid:")) {
    const paymentId = Number(query.data.slice(5));
    if (!Number.isSafeInteger(paymentId) || paymentId < 1) return replaceCallbackMessage(env, query, "Invalid payment request.", backPlansMarkup());
    const payment = await env.DB.prepare(
      "SELECT id, course_id FROM payments WHERE id=? AND telegram_id=? AND status='awaiting_payment'"
    ).bind(paymentId, userId).first();
    if (!payment) return replaceCallbackMessage(env, query, "This payment request is not available. Start a new subscription request if needed.", backPlansMarkup());
    await env.DB.prepare(
      "INSERT INTO payment_utr_sessions_multi(telegram_id, payment_id, updated_at) VALUES (?, ?, datetime('now')) " +
      "ON CONFLICT(telegram_id,payment_id) DO UPDATE SET updated_at=datetime('now')"
    ).bind(userId, paymentId).run();
    return replaceCallbackMessage(env, query, "✅ After completing the payment, send your UTR/reference number here as a message. I’ll forward it for admin verification. Do not share your UPI PIN or OTP.\n\n💬 Need help? Contact @Name_8861", {reply_markup:{inline_keyboard:[[{text:"👨‍💻 Contact Developer",url:"https://t.me/Name_8861"}],[{text:"⬅️ Back to plan options",callback_data:"member:plans:"+payment.course_id}]]}});
  }
  if (query.data && query.data.startsWith("buy:")) {
    const planId = Number(query.data.slice(4));
    if (!Number.isInteger(planId) || planId < 1) return sendMessage(env, chatId, "Invalid plan.", backPlansMarkup());
    return startPurchase(env, chatId, userId, planId);
  }
}

export async function handleChannelPost(message, env) {
  return handleCourseChannelPost(message, env);
}

async function deliverProtectedVideo(env, chatId, userId, video) {
  const sent = await sendVideo(env, chatId, video.file_id, video.caption || "", true, {
    reply_markup: { inline_keyboard: [[{ text: "🎲 Random Video", callback_data: "random" }]] }
  });
  await env.DB.prepare(
    "INSERT OR IGNORE INTO user_video_history(telegram_id, video_id, sent_at) VALUES (?, ?, datetime('now'))"
  ).bind(String(userId), video.id).run();
  return sent;
}

async function deliverTrial(env, chatId, userId) {
  const video = await getRandomVideo(env.DB, userId);
  if (!video) return sendMessage(env, chatId, "No videos are available yet. Please try again later.");
  const reserved = await env.DB.prepare(
    "UPDATE users SET trial_remaining=trial_remaining-1 WHERE telegram_id=? AND trial_remaining>0 AND is_blocked=0 RETURNING trial_remaining"
  ).bind(userId).first();
  if (!reserved) return sendMessage(env, chatId, "Your five-video trial has been used. Choose a subscription to continue.");
  try {
    await deliverProtectedVideo(env, chatId, userId, video);
    await sendMessage(env, chatId, "🎁 Trial video sent. " + reserved.trial_remaining + " trial video(s) remaining.");
  } catch (error) {
    await env.DB.prepare("UPDATE users SET trial_remaining=trial_remaining+1 WHERE telegram_id=?")
      .bind(userId).run();
    throw error;
  }
}

async function deliverRandom(env, chatId, userId) {
  const sub = await getActiveSubscription(env.DB, userId);
  if (!sub) {
    return sendMessage(env, chatId,
      "🔒 Random videos require an active subscription. You can still use any remaining trial videos.",
      backHomeMarkup(env));
  }
  const video = await getRandomVideo(env.DB, userId);
  if (!video) return sendMessage(env, chatId, "No videos are available yet. Please try again later.");
  return deliverProtectedVideo(env, chatId, userId, video);
}

async function showSubscription(env, chatId, userId) {
  const sub = await getActiveSubscription(env.DB, userId);
  if (!sub) return sendMessage(env, chatId, "You don't have an active subscription. Choose Subscription to view subscription options.", backHomeMarkup(env));
  return sendMessage(env, chatId, "👑 Active plan: " + sub.plan_name + "\nExpires: " + sub.expires_at + " UTC");
}

async function showPlans(env, chatId) {
  const plans = await listPlans(env.DB);
  if (!plans.length) return sendMessage(env, chatId, "No plans are available yet. Please check back later.", backHomeMarkup(env));
  const keyboard = plans.map(function (plan) {
    return [{
      text: plan.name + " – ₹" + (plan.amount_paise / 100).toFixed(2) + " / " + plan.duration_days + " days",
      callback_data: "buy:" + plan.id
    }];
  });
  return sendMessage(env, chatId, "💳 Choose a subscription option:", {
    reply_markup: { inline_keyboard: [...keyboard, [{ text: "⬅️ Back to Main Menu", callback_data: "back:home" }]] }
  });
}

async function startPurchase(env, chatId, userId, planId) {
  try {
    const request = await createManualPaymentRequest(env, userId, planId);
    const amount = (request.plan.amount_paise / 100).toFixed(2);
    const upiUri = "upi://pay?pa=" + encodeURIComponent(request.upiId) +
      "&pn=" + encodeURIComponent(request.payeeName) +
      "&am=" + encodeURIComponent(amount) + "&cu=INR&tn=" + encodeURIComponent("V-Stream request #" + request.id);
    const qrUrl = "https://api.qrserver.com/v1/create-qr-code/?size=420x420&margin=12&data=" + encodeURIComponent(upiUri);
    return telegramCall(env, "sendPhoto", {
      chat_id: chatId,
      photo: qrUrl,
      caption: "<b>💳 𝗦𝗨𝗕𝗦𝗖𝗥𝗜𝗣𝗧𝗜𝗢𝗡 𝗣𝗔𝗬𝗠𝗘𝗡𝗧</b>\n\n<blockquote>📦 Plan: <b>" + request.plan.name + "</b>\n💰 Amount: <b>₹" + amount + "</b>\n🧾 Request: <b>#" + request.id + "</b>\n\nScan this QR with your UPI app. Verify the payee and amount before paying.</blockquote>\n" + SUPPORT_HTML,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: "✅ Paid — Submit UTR", callback_data: "paid:" + request.id }], [SUPPORT_BUTTON], [{ text: "⬅️ Back to subscription options", callback_data: "back:plans" }]]
      }
    });
  } catch (error) {
    console.error("Could not create manual UPI request:", error);
    return sendMessage(env, chatId, "<b>⚠️ Payment could not be started.</b>\n" + SUPPORT_HTML, { parse_mode: "HTML", reply_markup: { inline_keyboard: [[SUPPORT_BUTTON], [{ text: "⬅️ Back to subscription options", callback_data: "back:plans" }]] } });
  }
}
