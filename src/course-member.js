import { sendMessage, sendVideo, telegramCall } from "./telegram-api.js";
import { createManualPaymentRequest } from "./payments.js";
import { SUPPORT_HTML, SUPPORT_BUTTON } from "./support.js";

const home = id => ({ reply_markup: { inline_keyboard: [[{text:"📦 Choose another plan",callback_data:"member:courses"}],[{text:"❓ Help",callback_data:"help"}]] } });
const money = n => "₹" + (Number(n || 0) / 100).toFixed(2);
const esc = value => String(value || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
const trialLimit = env => {
  const value = Number(env.TRIAL_VIDEO_LIMIT || 5);
  return Number.isInteger(value) && value >= 1 && value <= 20 ? value : 5;
};

export async function sendCourseList(env, chatId) {
  const r=await env.DB.prepare("SELECT id,name,description FROM courses WHERE active=1 ORDER BY id").all();
  const rows=r.results || [];
  if (!rows.length) return sendMessage(env,chatId,"🎓 No plans are available right now. Please check back later.");
  const buttons=rows.map(c=>[{text:"📦 "+String(c.name).slice(0,55),callback_data:"member:course:"+c.id}]);
  await sendMessage(env,chatId,"📦 <b>CHOOSE YOUR PLAN</b>\n\n<blockquote>Select a plan to view its video library, free trial and subscription options.</blockquote>",{parse_mode:"HTML",reply_markup:{inline_keyboard:buttons}});
}

async function selectedCourse(env,userId) {
  const r=await env.DB.prepare("SELECT c.* FROM user_course_selection s JOIN courses c ON c.id=s.course_id WHERE s.telegram_id=? AND c.active=1")
    .bind(String(userId)).first();
  return r;
}

async function showCourse(env,chatId,userId,id) {
  const c=await env.DB.prepare("SELECT * FROM courses WHERE id=? AND active=1").bind(id).first();
  if (!c) return sendMessage(env,chatId,"This plan is unavailable.",home());
  await env.DB.prepare("INSERT INTO user_course_selection(telegram_id,course_id,updated_at) VALUES (?,?,datetime('now')) ON CONFLICT(telegram_id) DO UPDATE SET course_id=excluded.course_id,updated_at=datetime('now')")
    .bind(String(userId),id).run();
  const trial=await env.DB.prepare("SELECT remaining FROM course_trials WHERE telegram_id=? AND course_id=?").bind(String(userId),id).first();
  const remaining=trial ? trial.remaining : trialLimit(env);
  const caption="📦 <b>"+esc(c.name)+"</b>\n\n<blockquote>"+esc(c.description || "Explore this plan library.")+"</blockquote>\n\n🎁 <b>Trial videos left:</b> "+remaining;
  const buttons=[
    [{text:"🎁 Trial Videos",callback_data:"member:trial:"+id},{text:"💳 Subscription",callback_data:"member:plans:"+id}],
    [{text:"🎲 Random Video",callback_data:"member:random:"+id},{text:"👑 My Subscriptions",callback_data:"member:subs:"+id}],
    [{text:"📦 Switch Plan",callback_data:"member:courses"},{text:"❓ Help",callback_data:"help"}]
  ];
  if (c.welcome_media_file_id) {
    const method=c.welcome_media_type==="photo"?"sendPhoto":c.welcome_media_type==="animation"?"sendAnimation":"sendVideo";
    const field=c.welcome_media_type==="photo"?"photo":c.welcome_media_type==="animation"?"animation":"video";
    try {
      await telegramCall(env,method,{chat_id:chatId,[field]:c.welcome_media_file_id,caption:(c.welcome_text ? esc(c.welcome_text) : caption).slice(0,1024),parse_mode:"HTML",reply_markup:{inline_keyboard:buttons}});
      return;
    } catch(e) { console.error("Course welcome media failed:",e); }
  }
  return sendMessage(env,chatId,c.welcome_text ? esc(c.welcome_text) : caption,{parse_mode:"HTML",reply_markup:{inline_keyboard:buttons}});
}

async function randomVideo(db,userId,courseId) {
  let v=await db.prepare("SELECT id,file_id,caption FROM videos WHERE course_id=? AND id NOT IN (SELECT video_id FROM user_video_history WHERE telegram_id=?) ORDER BY RANDOM() LIMIT 1")
    .bind(courseId,String(userId)).first();
  if (v) return v;
  const count=await db.prepare("SELECT COUNT(*) AS n FROM videos WHERE course_id=?").bind(courseId).first();
  if (!count?.n) return null;
  await db.prepare("DELETE FROM user_video_history WHERE telegram_id=? AND video_id IN (SELECT id FROM videos WHERE course_id=?)").bind(String(userId),courseId).run();
  return db.prepare("SELECT id,file_id,caption FROM videos WHERE course_id=? ORDER BY RANDOM() LIMIT 1").bind(courseId).first();
}

async function deliver(env,chatId,userId,video,courseId) {
  const sent=await sendVideo(env,chatId,video.file_id,video.caption || "",true,{reply_markup:{inline_keyboard:[[{text:"🎲 Another video",callback_data:"member:random:"+courseId},{text:"📦 Choose plan",callback_data:"member:courses"}]]}});
  await env.DB.prepare("INSERT OR IGNORE INTO user_video_history(telegram_id,video_id,sent_at) VALUES (?,?,datetime('now'))").bind(String(userId),video.id).run();
  await env.DB.prepare("INSERT INTO scheduled_message_deletions(chat_id,message_id,delete_at) VALUES (?,?,datetime('now','+2 hours'))").bind(String(chatId),sent.message_id).run();
  return sent;
}

async function trial(env,chatId,userId,courseId) {
  const c=await env.DB.prepare("SELECT id FROM courses WHERE id=? AND active=1").bind(courseId).first();
  if (!c) return sendMessage(env,chatId,"Plan unavailable.");
  await env.DB.prepare("INSERT OR IGNORE INTO course_trials(telegram_id,course_id,remaining) VALUES (?,?,?)").bind(String(userId),courseId,trialLimit(env)).run();
  const video=await randomVideo(env.DB,userId,courseId);
  if (!video) return sendMessage(env,chatId,"No videos are available in this plan yet. Please try again later.");
  const reservation=await env.DB.prepare("UPDATE course_trials SET remaining=remaining-1,updated_at=datetime('now') WHERE telegram_id=? AND course_id=? AND remaining>0 RETURNING remaining")
    .bind(String(userId),courseId).first();
  if (!reservation) return sendMessage(env,chatId,"🎁 Your trial for this plan is complete. Choose a subscription option to continue.",{reply_markup:{inline_keyboard:[[{text:"💳 View subscription options",callback_data:"member:plans:"+courseId}]]}});
  try {
    await deliver(env,chatId,userId,video,courseId);
    await sendMessage(env,chatId,"🎁 Trial video delivered. "+reservation.remaining+" trial video(s) remaining.");
  } catch(e) {
    await env.DB.prepare("UPDATE course_trials SET remaining=remaining+1 WHERE telegram_id=? AND course_id=?").bind(String(userId),courseId).run();
    throw e;
  }
}

async function random(env,chatId,userId,courseId) {
  const sub=await env.DB.prepare("SELECT id,plan_name,expires_at FROM subscriptions WHERE telegram_id=? AND course_id=? AND status='active' AND expires_at>datetime('now') ORDER BY expires_at DESC LIMIT 1")
    .bind(String(userId),courseId).first();
  if (!sub) return sendMessage(env,chatId,"🔒 Random videos need an active subscription for this plan. You can still use your remaining trial videos.",{reply_markup:{inline_keyboard:[[{text:"🎁 Use trial",callback_data:"member:trial:"+courseId}],[{text:"💳 View subscription options",callback_data:"member:plans:"+courseId}]]}});
  const v=await randomVideo(env.DB,userId,courseId);
  if (!v) return sendMessage(env,chatId,"No videos are available in this plan yet.");
  return deliver(env,chatId,userId,v,courseId);
}

async function plans(env,chatId,courseId) {
  const course=await env.DB.prepare("SELECT name FROM courses WHERE id=? AND active=1").bind(courseId).first();
  if (!course) return sendMessage(env,chatId,"Plan unavailable.");
  const r=await env.DB.prepare("SELECT id,name,amount_paise,duration_days FROM plans WHERE course_id=? AND active=1 ORDER BY duration_days").bind(courseId).all();
  const rows=(r.results || []).map(p=>[{text:String(p.name).slice(0,26)+" · "+money(p.amount_paise)+" / "+p.duration_days+"d",callback_data:"member:buy:"+p.id}]);
  if (!rows.length) return sendMessage(env,chatId,"No subscription options are available for "+course.name+" yet.",{reply_markup:{inline_keyboard:[[{text:"⬅️ Back to plan",callback_data:"member:course:"+courseId}]]}});
  rows.push([{text:"⬅️ Back to plan",callback_data:"member:course:"+courseId}]);
  return sendMessage(env,chatId,"💳 <b>SUBSCRIPTION OPTIONS</b>\nPlan: <b>"+esc(course.name)+"</b>\n\n<blockquote>Choose the subscription option that suits you.</blockquote>",{parse_mode:"HTML",reply_markup:{inline_keyboard:rows}});
}

async function subscriptions(env,chatId,userId) {
  const r=await env.DB.prepare("SELECT s.plan_name,s.expires_at,c.name AS course_name FROM subscriptions s LEFT JOIN courses c ON c.id=s.course_id WHERE s.telegram_id=? AND s.status='active' AND s.expires_at>datetime('now') ORDER BY s.expires_at").bind(String(userId)).all();
  const rows=r.results || [];
  return sendMessage(env,chatId,rows.length ? "👑 <b>YOUR ACTIVE SUBSCRIPTIONS</b>\n\n"+rows.map(x=>"📦 <b>"+esc(x.course_name || "Plan")+"</b>\n💳 Subscription: "+esc(x.plan_name)+"\n⏳ Expires: "+esc(x.expires_at)+" UTC").join("\n\n") : "No active subscriptions yet.",{...home(),parse_mode:"HTML"});
}

async function purchase(env,chatId,userId,planId) {
  try {
    const request=await createManualPaymentRequest(env,userId,planId);
    const amount=(request.plan.amount_paise/100).toFixed(2);
    const uri="upi://pay?pa="+encodeURIComponent(request.upiId)+"&pn="+encodeURIComponent(request.payeeName)+"&am="+encodeURIComponent(amount)+"&cu=INR&tn="+encodeURIComponent("V-Stream request #"+request.id);
    const qr="https://api.qrserver.com/v1/create-qr-code/?size=420x420&margin=12&data="+encodeURIComponent(uri);
    return telegramCall(env,"sendPhoto",{chat_id:chatId,photo:qr,caption:"<b>💳 𝗦𝗨𝗕𝗦𝗖𝗥𝗜𝗣𝗧𝗜𝗢𝗡 𝗣𝗔𝗬𝗠𝗘𝗡𝗧</b>\n\n<blockquote>📦 Selected plan: <b>"+esc(request.course.name)+"</b>\n💳 Subscription option: <b>"+esc(request.plan.name)+"</b>\n💰 Amount: <b>₹"+amount+"</b>\n🧾 Request: #"+request.id+"\n\nScan with your UPI app. Verify the payee and amount before paying. Never share your UPI PIN or OTP.</blockquote>\n"+SUPPORT_HTML,parse_mode:"HTML",reply_markup:{inline_keyboard:[[{text:"✅ Paid — Submit UTR",callback_data:"paid:"+request.id}],[SUPPORT_BUTTON],[{text:"⬅️ Back to subscription options",callback_data:"member:plans:"+request.course.id}]]}});
  } catch(e) {
    console.error("Plan payment request failed:",e);
    return sendMessage(env,chatId,"<b>⚠️ Payment request could not be started.</b>\n"+SUPPORT_HTML,{parse_mode:"HTML",reply_markup:{inline_keyboard:[[SUPPORT_BUTTON]]}});
  }
}

export async function handleCourseMemberCallback(query,env) {
  let data=String(query.data || "");
  const legacy=["trial","plans","random"];
  const isLegacy=legacy.includes(data) || data.startsWith("buy:") || data==="back:plans";
  const chatId=query.message?.chat?.id, userId=String(query.from?.id || "");
  if (!data.startsWith("member:") && !isLegacy) return false;
  if (!chatId || !userId) return true;
  if (isLegacy) {
    if (data.startsWith("buy:")) return purchase(env,chatId,userId,Number(data.slice(4)));
    const current=await selectedCourse(env,userId);
    if (!current) { await sendCourseList(env,chatId); return true; }
    data="member:"+(data==="back:plans" ? "plans" : data)+":"+current.id;
  }
  const p=data.split(":");
  const action=p[1], id=Number(p[2]);
  if (action==="courses") { await sendCourseList(env,chatId); return true; }
  if (action==="buy") {
    if (!Number.isInteger(id) || id<1) return true;
    const plan=await env.DB.prepare("SELECT id FROM plans WHERE id=? AND active=1").bind(id).first();
    if (!plan) { await sendMessage(env,chatId,"This plan is no longer available."); return true; }
    await purchase(env,chatId,userId,id); return true;
  }
  if (!Number.isInteger(id) || id<1) return true;
  if (action==="course") await showCourse(env,chatId,userId,id);
  else if (action==="trial") await trial(env,chatId,userId,id);
  else if (action==="plans") await plans(env,chatId,id);
  else if (action==="random") await random(env,chatId,userId,id);
  else if (action==="subs") await subscriptions(env,chatId,userId);
  return true;
}

export async function handleCourseMemberText(message,env) {
  const text=String(message.text || "").trim();
  if (!["🎲 Random Video","👑 My Subscription","🎁 Trial Videos","💳 Subscription","📦 Choose Plan","🎓 Choose Course"].includes(text)) return false;
  const chatId=message.chat.id,userId=String(message.from.id);
  if (text==="📦 Choose Plan" || text==="🎓 Choose Course") { await sendCourseList(env,chatId); return true; }
  const c=await selectedCourse(env,userId);
  if (!c) { await sendCourseList(env,chatId); return true; }
  if (text==="🎲 Random Video") await random(env,chatId,userId,c.id);
  else if (text==="🎁 Trial Videos") await trial(env,chatId,userId,c.id);
  else if (text==="💳 Subscription") await plans(env,chatId,c.id);
  else await subscriptions(env,chatId,userId);
  return true;
}

export async function handleCourseChannelPost(message,env) {
  const channelId=String(message.chat.id);
  const mapping=await env.DB.prepare("SELECT cc.course_id FROM course_channels cc JOIN courses c ON c.id=cc.course_id WHERE cc.channel_id=? AND cc.active=1 AND c.active=1").bind(channelId).first();
  let courseId=mapping?.course_id;
  if (!courseId && env.CHANNEL_ID && channelId===String(env.CHANNEL_ID)) {
    const general=await env.DB.prepare("SELECT id FROM courses WHERE name='General' AND active=1").first();
    courseId=general?.id;
  }
  if (!courseId) return false;
  const media=message.video || (message.document && String(message.document.mime_type || "").startsWith("video/") ? message.document : null);
  if (!media?.file_id) return true;
  await env.DB.prepare("INSERT OR IGNORE INTO videos(file_id,file_unique_id,caption,channel_message_id,course_id,source_channel_id) VALUES (?,?,?,?,?,?)")
    .bind(media.file_id,media.file_unique_id || null,message.caption || "",message.message_id,courseId,channelId).run();
  return true;
}
