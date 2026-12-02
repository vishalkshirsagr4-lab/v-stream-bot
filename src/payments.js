import { sendMessage } from "./telegram-api.js";
import { getAdminIds } from "./auth.js";
import { SUPPORT_HTML, SUPPORT_TEXT, SUPPORT_KEYBOARD } from "./support.js";

export async function createManualPaymentRequest(env, telegramId, planId) {
  if (!env.UPI_ID || !/^[\w.-]{2,256}@[\w.-]{2,64}$/.test(env.UPI_ID)) {
    throw new Error("A valid UPI_ID Worker secret is not configured");
  }
  const plan = await env.DB.prepare(
    "SELECT p.id, p.course_id, p.name, p.amount_paise, p.duration_days FROM plans p JOIN courses c ON c.id=p.course_id WHERE p.id=? AND p.active=1 AND c.active=1"
  ).bind(planId).first();
  if (!plan) throw new Error("Plan not found or inactive");

  const reference = "manual-" + crypto.randomUUID().replace(/-/g, "");
  const result = await env.DB.prepare(
    "INSERT INTO payments(telegram_id, plan_id, course_id, plan_name, duration_days, payment_link_id, amount_paise, currency, status) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, 'INR', 'awaiting_payment')"
  ).bind(String(telegramId), plan.id, plan.course_id, plan.name, plan.duration_days, reference, plan.amount_paise).run();

  return {
    id: Number(result.meta.last_row_id),
    plan,
    course: await env.DB.prepare("SELECT id,name FROM courses WHERE id=?").bind(plan.course_id).first(),
    upiId: env.UPI_ID,
    payeeName: env.UPI_PAYEE_NAME || "Payment account"
  };
}

export async function submitManualUtr(env, telegramId, requestIdText, utrText, chatId) {
  const requestId = Number(requestIdText);
  const utr = String(utrText || "").trim().toUpperCase();
  if (!Number.isSafeInteger(requestId) || requestId < 1 || !/^[A-Z0-9]{8,30}$/.test(utr)) {
    await sendMessage(env, chatId,
      "Please send only your UTR/reference number (8–30 letters or digits).");
    return;
  }

  try {
    const result = await env.DB.prepare(
      "UPDATE payments SET utr=?, status='pending_review' " +
      "WHERE id=? AND telegram_id=? AND status='awaiting_payment' AND utr IS NULL"
    ).bind(utr, requestId, String(telegramId)).run();

    if (!result.meta.changes) {
      await env.DB.prepare(
        "DELETE FROM payment_utr_sessions_multi WHERE telegram_id=? AND payment_id=?"
      ).bind(String(telegramId), requestId).run();
      await sendMessage(env, chatId,
        "This payment request is no longer waiting for a UTR. Please open the correct payment and tap Paid — Submit UTR again.");
      return;
    }
  } catch (error) {
    if (String(error && error.message || error).toLowerCase().includes("unique")) {
      await env.DB.prepare(
        "DELETE FROM payment_utr_sessions_multi WHERE telegram_id=? AND payment_id=?"
      ).bind(String(telegramId), requestId).run();
      await sendMessage(env, chatId, "That UTR has already been submitted. Please check the number.");
      return;
    }
    throw error;
  }

  try {
    await sendMessage(env, chatId,
      "<b>🧾 UTR received!</b>\nYour payment is now pending admin verification. Your subscription will activate after the payment is confirmed.", { parse_mode: "HTML" });
  } catch (error) {
    console.error("Could not acknowledge UTR submission to buyer:", error);
  }

  const payment = await env.DB.prepare(
    "SELECT p.id, p.plan_name, p.amount_paise, p.duration_days, c.name AS course_name, u.username, u.first_name " +
    "FROM payments p LEFT JOIN users u ON u.telegram_id=p.telegram_id LEFT JOIN courses c ON c.id=p.course_id WHERE p.id=?"
  ).bind(requestId).first();
  const username = payment && payment.username ? "@" + payment.username : "Not set";
  const card = "🔔 NEW PAYMENT — REVIEW REQUIRED\\n\\n" +
    "🧾 Request: #" + requestId + "\\n" +
    "👤 User: " + (payment && payment.first_name || "Unknown") + "\\n" +
    "🔗 Username: " + username + "\\n" +
    "🆔 Telegram ID: " + telegramId + "\\n\\n" +
    "📦 Plan: " + (payment && payment.course_name || "Unknown") + "\\n" +
    "💳 Subscription option: " + (payment && payment.plan_name || "Unknown") + "\\n" +
    "💰 Amount: ₹" + (payment ? (payment.amount_paise / 100).toFixed(2) : "Unknown") + "\\n" +
    "📅 Duration: " + (payment ? payment.duration_days + " days" : "Unknown") + "\\n" +
    "🏷 UTR: " + utr;
  const markup = { reply_markup: { inline_keyboard: [[
    { text: "✅ Approve", callback_data: "payreview:approve:" + requestId },
    { text: "❌ Reject", callback_data: "payreview:reject:" + requestId }
  ]] } };
  const admins = getAdminIds(env);
  for (const adminId of admins) {
    try { await sendMessage(env, adminId, card, markup); }
    catch (error) { console.error("Could not notify payment admin:", adminId, error); }
  }
}

export async function approveManualPayment(env, paymentId, adminId) {
  const id = Number(paymentId);
  if (!Number.isSafeInteger(id) || id < 1) return { ok: false, reason: "Invalid payment request ID." };

  const results = await env.DB.batch([
    env.DB.prepare(
      "UPDATE payments SET status='paid', paid_at=datetime('now'), reviewed_by=?, reviewed_at=datetime('now') " +
      "WHERE id=? AND status='pending_review' AND utr IS NOT NULL"
    ).bind(String(adminId), id),
    env.DB.prepare(
      "INSERT OR IGNORE INTO subscriptions(payment_id, telegram_id, course_id, plan_name, starts_at, expires_at, status) " +
      "SELECT id, telegram_id, course_id, plan_name, " +
      "datetime(MAX(julianday('now'), COALESCE((SELECT MAX(julianday(expires_at)) FROM subscriptions " +
      "WHERE telegram_id=payments.telegram_id AND course_id=payments.course_id AND status='active'), julianday('now')))), " +
      "datetime(MAX(julianday('now'), COALESCE((SELECT MAX(julianday(expires_at)) FROM subscriptions " +
      "WHERE telegram_id=payments.telegram_id AND course_id=payments.course_id AND status='active'), julianday('now'))) + duration_days), " +
      "'active' FROM payments WHERE id=? AND status='paid'"
    ).bind(id)
  ]);

  const changed = Number(results[0] && results[0].meta && results[0].meta.changes || 0);
  if (!changed) return { ok: false, reason: "Request not found, already reviewed, or UTR not submitted." };

  const record = await env.DB.prepare(
    "SELECT s.telegram_id, s.plan_name, s.expires_at, c.name AS course_name FROM subscriptions s LEFT JOIN courses c ON c.id=s.course_id WHERE s.payment_id=?"
  ).bind(id).first();
  if (record) {
    try {
      await sendMessage(env, record.telegram_id,
        "✅ Your payment was verified. Your " + record.plan_name +
        " subscription for " + (record.course_name || "your plan") + " is active until " + record.expires_at + " UTC.");
    } catch (error) {
      console.error("Payment approval notification failed:", error);
    }
  }
  return { ok: true, record };
}

export async function rejectManualPayment(env, paymentId, adminId, reason) {
  const id = Number(paymentId);
  if (!Number.isSafeInteger(id) || id < 1) return { ok: false, reason: "Invalid payment request ID." };
  const record = await env.DB.prepare(
    "SELECT telegram_id FROM payments WHERE id=? AND status='pending_review'"
  ).bind(id).first();
  if (!record) return { ok: false, reason: "Pending request not found or already reviewed." };

  const result = await env.DB.prepare(
    "UPDATE payments SET status='rejected', reviewed_by=?, reviewed_at=datetime('now'), review_note=? " +
    "WHERE id=? AND status='pending_review'"
  ).bind(String(adminId), String(reason || "Payment could not be verified").slice(0, 200), id).run();
  if (!result.meta.changes) return { ok: false, reason: "Request was already reviewed." };

  try {
    await sendMessage(env, record.telegram_id,
      "<b>❌ Payment request #"+id+" could not be verified.</b>\nPlease contact support if you believe this is a mistake."+SUPPORT_HTML, { parse_mode: "HTML", ...SUPPORT_KEYBOARD });
  } catch (error) {
    console.error("Payment rejection notification failed:", error);
  }
  return { ok: true };
}
