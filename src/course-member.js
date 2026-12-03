import { sendMessage, sendVideo, telegramCall } from "./telegram-api.js";
import { createManualPaymentRequest } from "./payments.js";
import { SUPPORT_HTML, SUPPORT_BUTTON } from "./support.js";

const home = () => ({ reply_markup: { inline_keyboard: [
  [{ text: "📦 Browse Plans", callback_data: "member:courses" }],
  [{ text: "❓ Help", callback_data: "help" }]
] } });
const money = n => "₹" + (Number(n || 0) / 100).toFixed(2);
const esc = value => String(value || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
const trialLimit = env => {
  const value = Number(env.TRIAL_VIDEO_LIMIT || 5);
  return Number.isInteger(value) && value >= 1 && value <= 20 ? value : 5;
};
const remainingDays = expiresAt => Math.max(0, Math.ceil((new Date(String(expiresAt).replace(" ", "T") + "Z").getTime() - Date.now()) / 86400000));
const planIcon = days => days >= 365 ? "👑" : days >= 90 ? "🔥" : days >= 30 ? "🌟" : "💎";

async function deleteSourceMessage(env, chatId, sourceMessage, preserveVideo = false) {
  if (!sourceMessage?.message_id) return;
  if (preserveVideo && (sourceMessage.video || (sourceMessage.document && String(sourceMessage.document.mime_type || "").startsWith("video/")))) return;
  try {
    await telegramCall(env, "deleteMessage", { chat_id: chatId, message_id: sourceMessage.message_id });
  } catch (error) {
    console.warn("Could not remove previous menu message:", error.message || error);
  }
}

async function replaceMenu(env, chatId, sourceMessage, text, extra = {}) {
  if (sourceMessage?.message_id) {
    try {
      await telegramCall(env, "editMessageText", {
        chat_id: chatId,
        message_id: sourceMessage.message_id,
        text,
        ...(extra.parse_mode ? { parse_mode: extra.parse_mode } : {}),
        ...(extra.reply_markup ? { reply_markup: extra.reply_markup } : {})
      });
      return;
    } catch (error) {
      if (String(error.message || error).toLowerCase().includes("message is not modified")) return;
      await deleteSourceMessage(env, chatId, sourceMessage, true);
    }
  }
  return sendMessage(env, chatId, text, extra);
}

export async function sendCourseList(env, chatId, sourceMessage = null) {
  const r = await env.DB.prepare("SELECT id,name,description FROM courses WHERE active=1 ORDER BY id").all();
  const rows = r.results || [];
  if (!rows.length) return replaceMenu(env, chatId, sourceMessage, "🎓 No plans are available right now. Please check back later.", home());
  const buttons = rows.map(c => [{ text: "📦 " + String(c.name).slice(0,55), callback_data: "member:course:" + c.id }]);
  buttons.push([{ text: "👑 My Subscriptions", callback_data: "member:subs:0" }]);
  return replaceMenu(env, chatId, sourceMessage,
    "📦 <b>CHOOSE YOUR PLAN</b>\n\n<blockquote>Select a plan to view its video library, free trial and subscription options.</blockquote>",
    { parse_mode: "HTML", reply_markup: { inline_keyboard: buttons } });
}

async function selectedCourse(env,userId) {
  return env.DB.prepare("SELECT c.* FROM user_course_selection s JOIN courses c ON c.id=s.course_id WHERE s.telegram_id=? AND c.active=1")
    .bind(String(userId)).first();
}

async function showCourse(env,chatId,userId,id,sourceMessage = null) {
  const c = await env.DB.prepare("SELECT * FROM courses WHERE id=? AND active=1").bind(id).first();
  if (!c) return replaceMenu(env, chatId, sourceMessage, "This plan is unavailable.", home());
  await env.DB.prepare("INSERT INTO user_course_selection(telegram_id,course_id,updated_at) VALUES (?,?,datetime('now')) ON CONFLICT(telegram_id) DO UPDATE SET course_id=excluded.course_id,updated_at=datetime('now')")
    .bind(String(userId),id).run();
  const trial = await env.DB.prepare("SELECT remaining FROM course_trials WHERE telegram_id=? AND course_id=?").bind(String(userId),id).first();
  const remaining = trial ? trial.remaining : trialLimit(env);
  const active = await env.DB.prepare("SELECT plan_name,expires_at FROM subscriptions WHERE telegram_id=? AND course_id=? AND status='active' AND expires_at>datetime('now') ORDER BY expires_at DESC LIMIT 1")
    .bind(String(userId), id).first();
  const subscriptionLine = active
    ? "\n\n<blockquote>🟢 <b>ACTIVE SUBSCRIPTION</b>\n" + esc(active.plan_name) + " · " + remainingDays(active.expires_at) + " day(s) left</blockquote>"
    : "";
  const caption = "📦 <b>" + esc(c.name) + "</b>\n\n<blockquote>" + esc(c.description || "Explore this plan library.") + "</blockquote>\n\n🎁 <b>Trial videos left:</b> " + remaining + subscriptionLine;
  const displayCaption = c.welcome_text ? esc(c.welcome_text) + "\n\n🎁 <b>Trial videos left:</b> " + remaining + subscriptionLine : caption;
  const buttons = [
    [{ text: "▶️ Watch Videos", callback_data: "member:library:" + id + ":0", style: "success" }],
    [{ text: "🎁 Trial Videos", callback_data: "member:trial:" + id, style: "primary" }, { text: "🎲 Random Video", callback_data: "member:random:" + id, style: "primary" }],
    [{ text: "💳 Subscription", callback_data: "member:plans:" + id, style: "primary" }, { text: "👑 My Subscriptions", callback_data: "member:subs:0" }],
    [{ text: "📦 Switch Plan", callback_data: "member:courses" }, { text: "❓ Help", callback_data: "help" }]
  ];
  if (c.welcome_media_file_id) {
    const method = c.welcome_media_type === "photo" ? "sendPhoto" : c.welcome_media_type === "animation" ? "sendAnimation" : "sendVideo";
    const field = c.welcome_media_type === "photo" ? "photo" : c.welcome_media_type === "animation" ? "animation" : "video";
    try {
      await deleteSourceMessage(env, chatId, sourceMessage, true);
      await telegramCall(env, method, { chat_id: chatId, [field]: c.welcome_media_file_id, caption: displayCaption.slice(0,1024), parse_mode: "HTML", reply_markup: { inline_keyboard: buttons } });
      return;
    } catch(e) { console.error("Course welcome media failed:",e); }
  }
  return replaceMenu(env, chatId, sourceMessage, displayCaption, { parse_mode: "HTML", reply_markup: { inline_keyboard: buttons } });
}

async function randomVideo(db,userId,courseId) {
  let v = await db.prepare("SELECT id,file_id,caption,source_channel_id,channel_message_id FROM videos WHERE course_id=? AND id NOT IN (SELECT video_id FROM user_video_history WHERE telegram_id=?) ORDER BY RANDOM() LIMIT 1")
    .bind(courseId,String(userId)).first();
  if (v) return v;
  const count = await db.prepare("SELECT COUNT(*) AS n FROM videos WHERE course_id=?").bind(courseId).first();
  if (!count?.n) return null;
  await db.prepare("DELETE FROM user_video_history WHERE telegram_id=? AND video_id IN (SELECT id FROM videos WHERE course_id=?)").bind(String(userId),courseId).run();
  return db.prepare("SELECT id,file_id,caption,source_channel_id,channel_message_id FROM videos WHERE course_id=? ORDER BY RANDOM() LIMIT 1").bind(courseId).first();
}

async function copyVideoToMember(env, chatId, video, replyMarkup) {
  if (video.source_channel_id && Number(video.channel_message_id) > 0) {
    return telegramCall(env, "copyMessage", {
      chat_id: chatId,
      from_chat_id: video.source_channel_id,
      message_id: Number(video.channel_message_id),
      protect_content: true,
      reply_markup: replyMarkup
    });
  }
  // Backward compatibility for older catalogue entries without channel message metadata.
  return sendVideo(env, chatId, video.file_id, video.caption || "", true, { reply_markup: replyMarkup });
}

async function deliver(env,chatId,userId,video,courseId) {
  const sent = await copyVideoToMember(env, chatId, video, {inline_keyboard:[[{text:"🎲 Another video",callback_data:"member:random:"+courseId},{text:"📦 Choose plan",callback_data:"member:courses"}]]});
  await env.DB.prepare("INSERT OR IGNORE INTO user_video_history(telegram_id,video_id,sent_at) VALUES (?,?,datetime('now'))").bind(String(userId),video.id).run();
  return sent;
}

async function library(env,chatId,userId,courseId,page = 0,sourceMessage = null) {
  const active = await env.DB.prepare("SELECT 1 AS ok FROM subscriptions WHERE telegram_id=? AND course_id=? AND status='active' AND expires_at>datetime('now') LIMIT 1")
    .bind(String(userId),courseId).first();
  if (!active) return replaceMenu(env,chatId,sourceMessage,"🔒 This video library needs an active subscription for this plan. You can still use your free trial.",{
    reply_markup:{inline_keyboard:[
      [{text:"🎁 Use Trial",callback_data:"member:trial:"+courseId,style:"success"}],
      [{text:"💳 View Subscription",callback_data:"member:plans:"+courseId,style:"primary"}],
      [{text:"⬅️ Back to Plan",callback_data:"member:course:"+courseId}]
    ]}
  });
  const course = await env.DB.prepare("SELECT name FROM courses WHERE id=? AND active=1").bind(courseId).first();
  if (!course) return replaceMenu(env,chatId,sourceMessage,"This plan is unavailable.",home());
  const pageSize = 8;
  const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM videos WHERE course_id=?").bind(courseId).first();
  const total = Number(count?.total || 0);
  if (!total) return replaceMenu(env,chatId,sourceMessage,"📭 No videos are available in this plan yet.",{
    reply_markup:{inline_keyboard:[[{text:"⬅️ Back to Plan",callback_data:"member:course:"+courseId}]]}
  });
  const pageCount = Math.ceil(total / pageSize);
  const safePage = Math.min(Math.max(0,Number.isInteger(page) ? page : 0),pageCount-1);
  const result = await env.DB.prepare("SELECT id,caption FROM videos WHERE course_id=? ORDER BY id LIMIT ? OFFSET ?")
    .bind(courseId,pageSize,safePage*pageSize).all();
  const videos = result.results || [];
  const keyboard = videos.map((video,index) => [{
    text: "▶️ " + String(safePage*pageSize+index+1).padStart(2,"0") + " · " + String(video.caption || "Video").replace(/\\s+/g," ").slice(0,34),
    callback_data: "member:watch:"+courseId+":"+video.id+":"+safePage,
    style: "success"
  }]);
  const nav = [];
  if (safePage > 0) nav.push({text:"⬅️ Previous",callback_data:"member:library:"+courseId+":"+(safePage-1)});
  if (safePage < pageCount-1) nav.push({text:"Next ➡️",callback_data:"member:library:"+courseId+":"+(safePage+1)});
  if (nav.length) keyboard.push(nav);
  keyboard.push([{text:"🎲 Random Video",callback_data:"member:random:"+courseId,style:"primary"}]);
  keyboard.push([{text:"⬅️ Back to Plan",callback_data:"member:course:"+courseId},{text:"👑 My Subscriptions",callback_data:"member:subs:0"}]);
  return replaceMenu(env,chatId,sourceMessage,
    "🎬 <b>"+esc(course.name)+" · VIDEO LIBRARY</b>\\n\\n<blockquote>Choose a video to watch. Showing "+(safePage*pageSize+1)+"–"+Math.min((safePage+1)*pageSize,total)+" of "+total+" videos.</blockquote>",
    {parse_mode:"HTML",reply_markup:{inline_keyboard:keyboard}});
}

async function watchVideo(env,chatId,userId,courseId,videoId,page,sourceMessage = null) {
  const active = await env.DB.prepare("SELECT 1 AS ok FROM subscriptions WHERE telegram_id=? AND course_id=? AND status='active' AND expires_at>datetime('now') LIMIT 1")
    .bind(String(userId),courseId).first();
  if (!active) return library(env,chatId,userId,courseId,page,sourceMessage);
  const video = await env.DB.prepare("SELECT id,file_id,caption,source_channel_id,channel_message_id FROM videos WHERE id=? AND course_id=?").bind(videoId,courseId).first();
  if (!video) return library(env,chatId,userId,courseId,page,sourceMessage);
  await deleteSourceMessage(env,chatId,sourceMessage,true);
  const sent = await copyVideoToMember(env, chatId, video, {inline_keyboard:[
    [{text:"📚 Back to Video List",callback_data:"member:library:"+courseId+":"+page,style:"primary"}],
    [{text:"🎲 Random Video",callback_data:"member:random:"+courseId,style:"success"},{text:"📦 Choose Plan",callback_data:"member:courses"}]
  ]});
  await env.DB.prepare("INSERT OR IGNORE INTO user_video_history(telegram_id,video_id,sent_at) VALUES (?,?,datetime('now'))").bind(String(userId),video.id).run();
  return sent;
}

async function trial(env,chatId,userId,courseId,sourceMessage = null) {
  const c = await env.DB.prepare("SELECT id FROM courses WHERE id=? AND active=1").bind(courseId).first();
  if (!c) return replaceMenu(env,chatId,sourceMessage,"Plan unavailable.",home());
  await env.DB.prepare("INSERT OR IGNORE INTO course_trials(telegram_id,course_id,remaining) VALUES (?,?,?)").bind(String(userId),courseId,trialLimit(env)).run();
  const video = await randomVideo(env.DB,userId,courseId);
  if (!video) return replaceMenu(env,chatId,sourceMessage,"No videos are available in this plan yet. Please try again later.",home());
  const reservation = await env.DB.prepare("UPDATE course_trials SET remaining=remaining-1,updated_at=datetime('now') WHERE telegram_id=? AND course_id=? AND remaining>0 RETURNING remaining")
    .bind(String(userId),courseId).first();
  if (!reservation) return replaceMenu(env,chatId,sourceMessage,"🎁 Your trial for this plan is complete. Choose a subscription option to continue.",{reply_markup:{inline_keyboard:[[{text:"💳 View subscription options",callback_data:"member:plans:"+courseId}],[{text:"⬅️ Back to plan",callback_data:"member:course:"+courseId}]]}});
  try {
    await deleteSourceMessage(env,chatId,sourceMessage);
    await deliver(env,chatId,userId,video,courseId);
    await sendMessage(env,chatId,"🎁 Trial video delivered. "+reservation.remaining+" trial video(s) remaining.");
  } catch(e) {
    await env.DB.prepare("UPDATE course_trials SET remaining=remaining+1 WHERE telegram_id=? AND course_id=?").bind(String(userId),courseId).run();
    throw e;
  }
}

async function random(env,chatId,userId,courseId,sourceMessage = null) {
  const sub = await env.DB.prepare("SELECT id,plan_name,expires_at FROM subscriptions WHERE telegram_id=? AND course_id=? AND status='active' AND expires_at>datetime('now') ORDER BY expires_at DESC LIMIT 1")
    .bind(String(userId),courseId).first();
  if (!sub) return replaceMenu(env,chatId,sourceMessage,"🔒 Random videos need an active subscription for this plan. You can still use your remaining trial videos.",{reply_markup:{inline_keyboard:[[{text:"🎁 Use trial",callback_data:"member:trial:"+courseId}],[{text:"💳 View subscription options",callback_data:"member:plans:"+courseId}]]}});
  const v = await randomVideo(env.DB,userId,courseId);
  if (!v) return replaceMenu(env,chatId,sourceMessage,"No videos are available in this plan yet.",home());
  await deleteSourceMessage(env,chatId,sourceMessage,true);
  return deliver(env,chatId,userId,v,courseId);
}

async function plans(env,chatId,courseId,userId,sourceMessage = null) {
  const course = await env.DB.prepare("SELECT name FROM courses WHERE id=? AND active=1").bind(courseId).first();
  if (!course) return replaceMenu(env,chatId,sourceMessage,"Plan unavailable.",home());
  const active = await env.DB.prepare("SELECT plan_name,expires_at FROM subscriptions WHERE telegram_id=? AND course_id=? AND status='active' AND expires_at>datetime('now') ORDER BY expires_at DESC LIMIT 1")
    .bind(String(userId),courseId).first();
  const r = await env.DB.prepare("SELECT id,name,amount_paise,duration_days FROM plans WHERE course_id=? AND active=1 ORDER BY duration_days").bind(courseId).all();
  const options = r.results || [];
  const rows = options.map(p => [{
    text: planIcon(p.duration_days) + " " + String(p.name).slice(0,22) + " · " + money(p.amount_paise) + " / " + p.duration_days + "d",
    callback_data: "member:buy:" + p.id
  }]);
  if (active) {
    rows.unshift([{ text: "🟢 Active: " + String(active.plan_name).slice(0,24) + " · " + remainingDays(active.expires_at) + "d left", callback_data: "member:subs:0" }]);
  }
  rows.push([{ text: "👑 My Subscriptions", callback_data: "member:subs:0" }]);
  rows.push([{ text: "⬅️ Back to plan", callback_data: "member:course:" + courseId }]);
  const intro = active
    ? "<blockquote>🟢 Your current subscription is active until <b>" + esc(active.expires_at) + " UTC</b>. You can buy another option now; approved purchases extend from your current expiry, so remaining time is preserved.</blockquote>"
    : "<blockquote>Choose the subscription option that suits you.</blockquote>";
  const text = "💳 <b>SUBSCRIPTION OPTIONS</b>\nPlan: <b>" + esc(course.name) + "</b>\n\n" + intro;
  if (!options.length) return replaceMenu(env,chatId,sourceMessage,"No subscription options are available for "+course.name+" yet.",{reply_markup:{inline_keyboard:[[{text:"⬅️ Back to plan",callback_data:"member:course:"+courseId}]]}});
  return replaceMenu(env,chatId,sourceMessage,text,{parse_mode:"HTML",reply_markup:{inline_keyboard:rows}});
}

async function subscriptions(env,chatId,userId,sourceMessage = null) {
  const r = await env.DB.prepare("SELECT s.course_id,s.plan_name,s.expires_at,c.name AS course_name FROM subscriptions s LEFT JOIN courses c ON c.id=s.course_id WHERE s.telegram_id=? AND s.status='active' AND s.expires_at>datetime('now') ORDER BY s.expires_at")
    .bind(String(userId)).all();
  const rows = r.results || [];
  const buttons = [];
  const seenCourses = new Set();
  for (const sub of rows) {
    if (!seenCourses.has(sub.course_id)) {
      seenCourses.add(sub.course_id);
      buttons.push([{ text: "▶️ Watch Videos · " + String(sub.course_name || "Plan").slice(0,22), callback_data: "member:library:" + sub.course_id + ":0", style: "success" }]);
      buttons.push([{ text: "🔄 Renew / Buy More · " + String(sub.course_name || "Plan").slice(0,22), callback_data: "member:plans:" + sub.course_id, style: "primary" }]);
    }
  }
  buttons.push([{ text: "📦 Browse All Plans", callback_data: "member:courses" }]);
  const body = rows.length
    ? rows.map(x => "📦 <b>" + esc(x.course_name || "Plan") + "</b>\n👑 <b>" + esc(x.plan_name) + "</b>\n⏳ Expires: <b>" + esc(x.expires_at) + " UTC</b>\n🗓️ Remaining: <b>" + remainingDays(x.expires_at) + " day(s)</b>").join("\n\n")
    : "You don't have an active subscription yet. Browse the available plans to get started.";
  return replaceMenu(env,chatId,sourceMessage,"👑 <b>MY SUBSCRIPTIONS</b>\n\n"+body,{parse_mode:"HTML",reply_markup:{inline_keyboard:buttons}});
}

async function purchase(env,chatId,userId,planId,sourceMessage = null) {
  await deleteSourceMessage(env,chatId,sourceMessage);
  try {
    const request = await createManualPaymentRequest(env,userId,planId);
    const amount = (request.plan.amount_paise/100).toFixed(2);
    const uri = "upi://pay?pa="+encodeURIComponent(request.upiId)+"&pn="+encodeURIComponent(request.payeeName)+"&am="+encodeURIComponent(amount)+"&cu=INR&tn="+encodeURIComponent("V-Stream request #"+request.id);
    const qr = "https://api.qrserver.com/v1/create-qr-code/?size=420x420&margin=12&data="+encodeURIComponent(uri);
    return telegramCall(env,"sendPhoto",{chat_id:chatId,photo:qr,caption:"<b>💳 𝗦𝗨𝗕𝗦𝗖𝗥𝗜𝗣𝗧𝗜𝗢𝗡 𝗣𝗔𝗬𝗠𝗘𝗡𝗧</b>\n\n<blockquote>📦 Selected plan: <b>"+esc(request.course.name)+"</b>\n💳 Subscription option: <b>"+esc(request.plan.name)+"</b>\n💰 Amount: <b>₹"+amount+"</b>\n🧾 Request: #"+request.id+"\n\nScan with your UPI app. Verify the payee and amount before paying. Never share your UPI PIN or OTP.</blockquote>\n"+SUPPORT_HTML,parse_mode:"HTML",reply_markup:{inline_keyboard:[[{text:"✅ Paid — Submit UTR",callback_data:"paid:"+request.id}],[SUPPORT_BUTTON],[{text:"⬅️ Back to subscription options",callback_data:"member:plans:"+request.course.id}]]}});
  } catch(e) {
    console.error("Plan payment request failed:",e);
    return sendMessage(env,chatId,"<b>⚠️ Payment request could not be started.</b>\n"+SUPPORT_HTML,{parse_mode:"HTML",reply_markup:{inline_keyboard:[[SUPPORT_BUTTON],[{text:"⬅️ Browse plans",callback_data:"member:courses"}]]}});
  }
}

export async function handleCourseMemberCallback(query,env) {
  let data = String(query.data || "");
  const legacy = ["trial","plans","random"];
  const isLegacy = legacy.includes(data) || data.startsWith("buy:") || data === "back:plans";
  const chatId = query.message?.chat?.id, userId = String(query.from?.id || ""), sourceMessage = query.message;
  if (!data.startsWith("member:") && !isLegacy) return false;
  if (!chatId || !userId) return true;
  if (isLegacy) {
    if (data.startsWith("buy:")) return purchase(env,chatId,userId,Number(data.slice(4)),sourceMessage);
    const current = await selectedCourse(env,userId);
    if (!current) { await sendCourseList(env,chatId,sourceMessage); return true; }
    data = "member:"+(data === "back:plans" ? "plans" : data)+":"+current.id;
  }
  const p = data.split(":");
  const action = p[1], id = Number(p[2]);
  if (action === "courses") { await sendCourseList(env,chatId,sourceMessage); return true; }
  if (action === "buy") {
    if (!Number.isInteger(id) || id < 1) return true;
    const plan = await env.DB.prepare("SELECT id FROM plans WHERE id=? AND active=1").bind(id).first();
    if (!plan) return replaceMenu(env,chatId,sourceMessage,"This subscription option is no longer available.",home());
    await purchase(env,chatId,userId,id,sourceMessage); return true;
  }
  if (action === "subs") { await subscriptions(env,chatId,userId,sourceMessage); return true; }
  if (action === "library") {
    const page = Number(p[3] || 0);
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(page) || page < 0) return true;
    await library(env,chatId,userId,id,page,sourceMessage); return true;
  }
  if (action === "watch") {
    const videoId = Number(p[3]), page = Number(p[4] || 0);
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(videoId) || videoId < 1 || !Number.isInteger(page) || page < 0) return true;
    await watchVideo(env,chatId,userId,id,videoId,page,sourceMessage); return true;
  }
  if (!Number.isInteger(id) || id < 1) return true;
  if (action === "course") await showCourse(env,chatId,userId,id,sourceMessage);
  else if (action === "trial") await trial(env,chatId,userId,id,sourceMessage);
  else if (action === "plans") await plans(env,chatId,id,userId,sourceMessage);
  else if (action === "random") await random(env,chatId,userId,id,sourceMessage);
  return true;
}

export async function handleCourseMemberText(message,env) {
  const text = String(message.text || "").trim();
  if (!["🎲 Random Video","👑 My Subscription","🎁 Trial Videos","💳 Subscription","📦 Choose Plan","🎓 Choose Course"].includes(text)) return false;
  const chatId = message.chat.id, userId = String(message.from.id);
  if (text === "📦 Choose Plan" || text === "🎓 Choose Course") { await sendCourseList(env,chatId); return true; }
  const c = await selectedCourse(env,userId);
  if (!c) { await sendCourseList(env,chatId); return true; }
  if (text === "🎲 Random Video") await random(env,chatId,userId,c.id);
  else if (text === "🎁 Trial Videos") await trial(env,chatId,userId,c.id);
  else if (text === "💳 Subscription") await plans(env,chatId,c.id,userId);
  else await subscriptions(env,chatId,userId);
  return true;
}

export async function handleCourseChannelPost(message,env) {
  const channelId = String(message.chat.id);
  const mapping = await env.DB.prepare("SELECT cc.course_id FROM course_channels cc JOIN courses c ON c.id=cc.course_id WHERE cc.channel_id=? AND cc.active=1 AND c.active=1").bind(channelId).first();
  let courseId = mapping?.course_id;
  if (!courseId && env.CHANNEL_ID && channelId === String(env.CHANNEL_ID)) {
    const general = await env.DB.prepare("SELECT id FROM courses WHERE name='General' AND active=1").first();
    courseId = general?.id;
  }
  if (!courseId) return false;
  const media = message.video || (message.document && String(message.document.mime_type || "").startsWith("video/") ? message.document : null);
  if (!media?.file_id) return true;
  const existing = media.file_unique_id
    ? await env.DB.prepare("SELECT id FROM videos WHERE course_id=? AND file_unique_id=? LIMIT 1").bind(courseId,media.file_unique_id).first()
    : null;
  if (existing) {
    await env.DB.prepare(
      "UPDATE videos SET channel_message_id=?,source_channel_id=?,caption=CASE WHEN caption IS NULL OR caption='' THEN ? ELSE caption END WHERE id=?"
    ).bind(message.message_id,channelId,message.caption || "",existing.id).run();
  } else {
    await env.DB.prepare("INSERT OR IGNORE INTO videos(file_id,file_unique_id,caption,channel_message_id,course_id,source_channel_id) VALUES (?,?,?,?,?,?)")
      .bind(media.file_id,media.file_unique_id || null,message.caption || "",message.message_id,courseId,channelId).run();
  }
  return true;
}
