import { sendMessage, telegramCall } from "./telegram-api.js";
import { isOwner } from "./auth.js";

const owner = isOwner;
const kb = rows => ({ reply_markup: { inline_keyboard: rows } });
const cancelSetupKb = kb([[{text:"✖️ Cancel setup",callback_data:"course:cancelsetup"}]]);

const channelPickerKb = {
  reply_markup: {
    keyboard: [[{
      text: "📡 Select Channel from Telegram",
      request_chat: {
        request_id: 73142,
        chat_is_channel: true,
        user_administrator_rights: { can_manage_chat: true, can_post_messages: true },
        bot_administrator_rights: { can_manage_chat: true },
        request_title: true,
        request_username: true
      }
    }], [{ text: "✖️ Cancel setup" }]],
    resize_keyboard: true,
    one_time_keyboard: true
  }
};

async function connectSelectedChannel(env, adminId, chatId, courseId, selectedChatId) {
  try {
    const chat = await telegramCall(env, "getChat", { chat_id: selectedChatId });
    if (chat.type !== "channel") {
      await sendMessage(env, chatId, "Please select a Telegram channel, not a group or private chat.", channelPickerKb);
      return false;
    }
    const me = await telegramCall(env, "getMe", {});
    const member = await telegramCall(env, "getChatMember", { chat_id: chat.id, user_id: me.id });
    if (member.status !== "administrator" && member.status !== "creator") {
      await sendMessage(env, chatId, "The bot is not an administrator in " + (chat.title || "that channel") + ". Grant it channel administrator access, then select the channel again.", channelPickerKb);
      return false;
    }
    await env.DB.prepare("INSERT INTO course_channels(course_id,channel_id,channel_title) VALUES (?,?,?) ON CONFLICT(course_id,channel_id) DO UPDATE SET channel_title=excluded.channel_title,active=1")
      .bind(courseId, String(chat.id), chat.title || chat.username || String(chat.id)).run();
    await env.DB.prepare("DELETE FROM admin_course_sessions WHERE admin_id=?").bind(adminId).run();
    await sendMessage(env, chatId, "✅ Channel connected: " + (chat.title || chat.id) + "\nNew video posts in this channel will be indexed for this plan.", { reply_markup: { remove_keyboard: true } });
    await sendMessage(env, chatId, "What would you like to do next?", kb([
      [{ text: "➕ Add another channel", callback_data: "course:channel:" + courseId }],
      [{ text: "⚙️ Plan settings", callback_data: "course:view:" + courseId }]
    ]));
    return true;
  } catch (e) {
    const detail = String(e.message || e);
    const friendly = detail.toLowerCase().includes("chat not found")
      ? "Telegram cannot find this channel for the bot. Make sure the correct channel was selected and the bot has been added as an administrator."
      : "Could not verify the selected channel. Check that the bot is an administrator. Details: " + detail.slice(0, 150);
    await sendMessage(env, chatId, "⚠️ " + friendly + "\n\nTry selecting it again below.", channelPickerKb);
    return false;
  }
}


async function dashboard(env, chatId) {
  const rows = await env.DB.prepare("SELECT c.id,c.name,c.active,(SELECT COUNT(*) FROM course_channels cc WHERE cc.course_id=c.id AND cc.active=1) AS channels,(SELECT COUNT(*) FROM plans p WHERE p.course_id=c.id AND p.active=1) AS plans,(SELECT COUNT(*) FROM videos v WHERE v.course_id=c.id) AS videos FROM courses c ORDER BY c.id").all();
  const plans = rows.results || [];
  const buttons = [[{text:"➕ Add plan",callback_data:"course:add"}]];
  for (const c of plans) buttons.push([{text:(c.active ? "🟢 " : "⚪ ") + String(c.name).slice(0,22) + " · " + c.channels + "ch · " + c.videos + "v",callback_data:"course:view:"+c.id}]);
  await sendMessage(env, chatId, "📦 PLAN CONTROL CENTER\n\nManage plan channels, subscription options, welcome media and availability here. Changes are stored in D1; no per-plan Cloudflare secrets are needed.", kb(buttons));
}

async function viewCourse(env, chatId, id) {
  const c = await env.DB.prepare("SELECT * FROM courses WHERE id=?").bind(id).first();
  if (!c) return sendMessage(env, chatId, "Plan not found.");
  const ch = await env.DB.prepare("SELECT id,channel_id,channel_title,active FROM course_channels WHERE course_id=? ORDER BY id").bind(id).all();
  const subscriptionOptions = await env.DB.prepare("SELECT id,name,amount_paise,duration_days,active FROM plans WHERE course_id=? ORDER BY id").bind(id).all();
  const channelRows = ch.results || [];
  const optionRows = subscriptionOptions.results || [];
  const channels = channelRows.map(x => "• "+(x.channel_title || x.channel_id)+" ("+x.channel_id+")"+(x.active ? "" : " [off]")).join("\n") || "None";
  const optionText = optionRows.map(x => "• #"+x.id+" "+x.name+" · ₹"+(x.amount_paise/100).toFixed(2)+" / "+x.duration_days+" days"+(x.active ? "" : " [off]")).join("\n") || "None";
  const buttons = [
    [{text:"📤 Upload videos",callback_data:"course:upload:"+id}],
    [{text:"➕ Add channel",callback_data:"course:channel:"+id},{text:"➕ Add subscription option",callback_data:"course:plan:"+id}],
    ...channelRows.map(x=>[{text:(x.active ? "⏸ Disable " : "▶️ Enable ")+(x.channel_title || x.channel_id).slice(0,28),callback_data:"course:channeltoggle:"+x.id+":"+id},{text:"🗑",callback_data:"course:channelremove:"+x.id+":"+id}]),
    ...optionRows.map(x=>[{text:"✏️ "+x.name.slice(0,28),callback_data:"course:planedit:"+x.id+":"+id},{text:(x.active ? "⏸" : "▶️"),callback_data:"course:plantoggle:"+x.id+":"+id}]),
    [{text:"✏️ Rename",callback_data:"course:rename:"+id},{text:"📝 Description",callback_data:"course:desc:"+id}],
    [{text:"🖼 Set/update welcome media",callback_data:"course:welcome:"+id},{text:"🗑 Clear welcome",callback_data:"course:welcomeclear:"+id}],
    [{text:c.active ? "⏸ Disable plan" : "▶️ Enable plan",callback_data:"course:toggle:"+id}],
    [{text:"📦 Archive plan",callback_data:"course:delete:"+id}],
    [{text:"🗑 Delete permanently",callback_data:"course:deleteconfirm:"+id}],
    [{text:"⬅️ All plans",callback_data:"course:list"}]
  ];
  await sendMessage(env, chatId, "📦 "+c.name+"\n\n"+(c.description || "No description")+
    "\n\n📡 CONNECTED CHANNELS\n"+channels+"\n\n💳 SUBSCRIPTION OPTIONS\n"+optionText+
    "\n\n📚 Videos: "+(await env.DB.prepare("SELECT COUNT(*) AS n FROM videos WHERE course_id=?").bind(id).first()).n+
    "\nWelcome media: "+(c.welcome_media_file_id ? "Set" : "Not set"), kb(buttons));
}

async function setStage(env, adminId, stage, courseId=null) {
  await env.DB.prepare("INSERT INTO admin_course_sessions(admin_id,stage,course_id,updated_at) VALUES (?,?,?,datetime('now')) ON CONFLICT(admin_id) DO UPDATE SET stage=excluded.stage,course_id=excluded.course_id,draft_name=NULL,draft_description=NULL,draft_welcome_media_type=NULL,draft_welcome_media_file_id=NULL,updated_at=datetime('now')")
    .bind(adminId,stage,courseId).run();
}


async function startVideoUpload(env, adminId, chatId, courseId, channelRowId) {
  const channel = await env.DB.prepare(
    "SELECT id,channel_id,channel_title FROM course_channels WHERE id=? AND course_id=? AND active=1"
  ).bind(channelRowId, courseId).first();
  if (!channel) {
    await sendMessage(env, chatId, "That channel is no longer active. Open the plan and choose another channel.");
    return false;
  }

  try {
    const me = await telegramCall(env, "getMe", {});
    const member = await telegramCall(env, "getChatMember", { chat_id: channel.channel_id, user_id: me.id });
    const isAdmin = member.status === "creator" || member.status === "administrator";
    if (!isAdmin || (member.status !== "creator" && member.can_post_messages === false)) {
      await sendMessage(env, chatId,
        "The bot needs channel administrator permission with Post Messages enabled in " +
        (channel.channel_title || channel.channel_id) + ".");
      return false;
    }
  } catch (error) {
    await sendMessage(env, chatId,
      "I could not verify channel access. Make sure the bot is an administrator with Post Messages permission.\n" +
      String(error.message || error).slice(0, 180));
    return false;
  }

  await env.DB.prepare(
    "INSERT INTO admin_course_sessions(admin_id,stage,course_id,draft_name,updated_at) " +
    "VALUES (?,'video_upload',?,?,datetime('now')) " +
    "ON CONFLICT(admin_id) DO UPDATE SET stage='video_upload',course_id=excluded.course_id," +
    "draft_name=excluded.draft_name,draft_description=NULL,draft_welcome_media_type=NULL," +
    "draft_welcome_media_file_id=NULL,updated_at=datetime('now')"
  ).bind(adminId, courseId, String(channel.channel_id)).run();

  await sendMessage(env, chatId,
    "📤 BULK VIDEO UPLOAD ACTIVE\n\nPlan: " + (await env.DB.prepare("SELECT name FROM courses WHERE id=?").bind(courseId).first())?.name +
    "\nChannel: " + (channel.channel_title || channel.channel_id) +
    "\n\nNow forward or send multiple videos here — you do not need to select the plan again. " +
    "Videos are copied directly by Telegram into the selected channel; the bot does not download them. " +
    "\n\nSend /done when finished, or /cancelupload to stop.");
  return true;
}

export async function handleCourseAdminCommand(message, env, command) {
  if (!owner(message.from.id,env)) return false;
  if (command === "/courses" || command === "/plans") { await dashboard(env,message.chat.id); return true; }
  if (command === "/addcourse" || command === "/addplan") {
    await setStage(env,String(message.from.id),"new_name");
    await sendMessage(env,message.chat.id,"Send the new plan name. Example: Python Complete Plan\n\nYou can also use /cancel or /cancelcourse.",cancelSetupKb);
    return true;
  }
  return false;
}

export async function handleCourseAdminMessage(message, env) {
  if (!message.from || !message.chat || message.chat.type!=="private" || !owner(message.from.id,env)) return false;
  const adminId=String(message.from.id);
  const s=await env.DB.prepare("SELECT * FROM admin_course_sessions WHERE admin_id=?").bind(adminId).first();
  if (!s) return false;
  const chatId=message.chat.id;
  const text=String(message.text || message.caption || "").trim();
  if (s.stage==="video_upload") {
    if (text === "/done" || text === "/finishupload") {
      const total = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM videos WHERE course_id=? AND source_channel_id=? AND created_at>=?"
      ).bind(s.course_id, String(s.draft_name), s.updated_at).first();
      await env.DB.prepare("DELETE FROM admin_course_sessions WHERE admin_id=?").bind(adminId).run();
      await sendMessage(env, chatId,
        "✅ BULK UPLOAD FINISHED\n\nVideos indexed in this upload session: " + Number(total?.n || 0) +
        "\n\nThe upload session is closed.");
      return true;
    }
    if (text === "/cancelupload" || text === "/cancel") {
      await env.DB.prepare("DELETE FROM admin_course_sessions WHERE admin_id=?").bind(adminId).run();
      await sendMessage(env, chatId, "Bulk video upload cancelled. Videos already copied to the channel remain available.");
      return true;
    }

    const documentIsVideo = message.document &&
      (String(message.document.mime_type || "").toLowerCase().startsWith("video/") ||
       /\\.(mp4|m4v|mov|mkv|webm|avi)$/i.test(String(message.document.file_name || "")));
    const media = message.video || (documentIsVideo ? message.document : null);
    if (!media?.file_id) {
      await sendMessage(env, chatId, "Upload mode is active. Send one or more videos (including as files), then send /done.");
      return true;
    }

    const channelId = String(s.draft_name || "");
    const duplicate = media.file_unique_id
      ? await env.DB.prepare("SELECT id FROM videos WHERE course_id=? AND file_unique_id=? LIMIT 1").bind(s.course_id, media.file_unique_id).first()
      : await env.DB.prepare("SELECT id FROM videos WHERE course_id=? AND file_id=? LIMIT 1").bind(s.course_id, media.file_id).first();
    if (duplicate) {
      await sendMessage(env, chatId, "↪️ This video is already in this plan. Skipped duplicate.");
      return true;
    }

    try {
      const copied = await telegramCall(env, "copyMessage", {
        chat_id: channelId,
        from_chat_id: chatId,
        message_id: message.message_id,
        disable_notification: true
      });
      const channelMessageId = Number(copied?.message_id || 0);

      if (channelMessageId > 0) {
        const existing = media.file_unique_id
          ? await env.DB.prepare("SELECT id FROM videos WHERE course_id=? AND file_unique_id=? LIMIT 1").bind(s.course_id, media.file_unique_id).first()
          : null;
        if (existing) {
          await env.DB.prepare(
            "UPDATE videos SET channel_message_id=?,source_channel_id=? WHERE id=?"
          ).bind(channelMessageId, channelId, existing.id).run();
        } else {
          await env.DB.prepare(
            "INSERT OR IGNORE INTO videos(file_id,file_unique_id,caption,channel_message_id,course_id,source_channel_id) VALUES (?,?,?,?,?,?)"
          ).bind(media.file_id, media.file_unique_id || null, message.caption || "", channelMessageId, s.course_id, channelId).run();
        }
        await sendMessage(env, chatId,
          "✅ Added to the selected plan: " + String(message.caption || media.file_name || "Video").replace(/[\\r\\n]+/g, " ").slice(0, 70));
      } else {
        // Telegram may temporarily schedule large channel posts; channel_post will index it when published.
        await sendMessage(env, chatId, "⏳ Telegram has queued this channel post. It will be indexed when Telegram publishes it.");
      }
    } catch (error) {
      console.error("Bulk course video copy failed:", error);
      await sendMessage(env, chatId,
        "❌ Could not copy this video. The upload session is still active.\n" +
        String(error.message || error).slice(0, 220));
    }
    return true;
  }
  if (s.stage === "channel" && message.chat_shared?.chat_id) {
    await connectSelectedChannel(env, adminId, chatId, s.course_id, message.chat_shared.chat_id);
    return true;
  }
  if (text === "✖️ Cancel setup" || text==="/cancelcourse" || text==="/cancel") {
    await env.DB.prepare("DELETE FROM admin_course_sessions WHERE admin_id=?").bind(adminId).run();
    await sendMessage(env,chatId,"Plan setup cancelled.");
    return true;
  }
  if (s.stage==="new_name") {
    if (!text || text.startsWith("/") || text.length>70) { await sendMessage(env,chatId,"Send a plan name (1–70 characters).",cancelSetupKb); return true; }
    await env.DB.prepare("UPDATE admin_course_sessions SET stage='new_description',draft_name=? WHERE admin_id=?").bind(text,adminId).run();
    await sendMessage(env,chatId,"Now send a short plan description, or send - to skip.",cancelSetupKb);
    return true;
  }
  if (s.stage==="new_description") {
    const description=text==="-" ? "" : text.slice(0,500);
    try {
      const r=await env.DB.prepare("INSERT INTO courses(name,description) VALUES (?,?)").bind(s.draft_name,description).run();
      await env.DB.prepare("DELETE FROM admin_course_sessions WHERE admin_id=?").bind(adminId).run();
      await sendMessage(env,chatId,"✅ Plan created: "+s.draft_name+"\nNext, connect one or more Telegram channels and add subscription options.",kb([[{text:"➕ Add first channel",callback_data:"course:channel:"+r.meta.last_row_id}],[{text:"⚙️ Open plan settings",callback_data:"course:view:"+r.meta.last_row_id}]]));
    } catch (e) { await sendMessage(env,chatId,"Could not create plan. The name may already be in use."); }
    return true;
  }
  if (s.stage==="channel") {
    if (!text) {
      await sendMessage(env, chatId, "Tap the button below to choose a channel from your Telegram chat list. You can also send its numeric ID or public @username.", channelPickerKb);
      return true;
    }
    if (!/^-100\d{5,}$/.test(text) && !/^@?[A-Za-z][A-Za-z0-9_]{4,}$/.test(text)) {
      await sendMessage(env, chatId, "Choose a channel using the button below, or send its numeric ID or public @username.", channelPickerKb);
      return true;
    }
    try {
      const chat = await telegramCall(env, "getChat", { chat_id: text });
      if (chat.type !== "channel") {
        await sendMessage(env, chatId, "That is not a channel. Please select a Telegram channel.", channelPickerKb);
        return true;
      }
      await connectSelectedChannel(env, adminId, chatId, s.course_id, chat.id);
    } catch (e) {
      const detail = String(e.message || e);
      await sendMessage(env, chatId, detail.toLowerCase().includes("chat not found")
        ? "Telegram cannot find this channel for the bot. The channel ID may be incorrect, or the bot has not been added to the channel. Add the bot as an administrator, then use Select Channel below."
        : "Could not verify the channel. Check the bot's administrator access. Details: " + detail.slice(0, 150), channelPickerKb);
    }
    return true;
  }
  if (s.stage==="plan") {
    const parts=text.split("|").map(x=>x.trim());
    const price=Number(parts[1]), days=Number(parts[2]);
    if (parts.length!==3 || !parts[0] || !Number.isFinite(price) || price<=0 || price>1000000 || !Number.isInteger(days) || days<1 || days>3650) {
      await sendMessage(env,chatId,"Use this format: Subscription option | price in ₹ | duration in days\nExample: Monthly | 99 | 30",cancelSetupKb); return true;
    }
    await env.DB.prepare("INSERT INTO plans(course_id,name,amount_paise,duration_days) VALUES (?,?,?,?)")
      .bind(s.course_id,parts[0].slice(0,50),Math.round(price*100),days).run();
    await env.DB.prepare("DELETE FROM admin_course_sessions WHERE admin_id=?").bind(adminId).run();
    await sendMessage(env,chatId,"✅ Subscription option added.",kb([[{text:"➕ Add subscription option",callback_data:"course:plan:"+s.course_id}],[{text:"⚙️ Plan settings",callback_data:"course:view:"+s.course_id}]]));
    return true;
  }
  if (s.stage==="plan_edit") {
    const parts=text.split("|").map(x=>x.trim());
    const price=Number(parts[1]), days=Number(parts[2]), planId=Number(s.draft_name);
    if (parts.length!==3 || !parts[0] || !Number.isFinite(price) || price<=0 || price>1000000 || !Number.isInteger(days) || days<1 || days>3650 || !Number.isInteger(planId)) {
      await sendMessage(env,chatId,"Use: Subscription option | price in ₹ | duration in days",cancelSetupKb); return true;
    }
    await env.DB.prepare("UPDATE plans SET name=?,amount_paise=?,duration_days=? WHERE id=? AND course_id=?")
      .bind(parts[0].slice(0,50),Math.round(price*100),days,planId,s.course_id).run();
    await env.DB.prepare("DELETE FROM admin_course_sessions WHERE admin_id=?").bind(adminId).run();
    await sendMessage(env,chatId,"✅ Plan updated.",kb([[{text:"⚙️ Plan settings",callback_data:"course:view:"+s.course_id}]]));
    return true;
  }
  if (s.stage==="rename" || s.stage==="description") {
    if (!text || text.startsWith("/")) { await sendMessage(env,chatId,"Send the new text, or /cancel.",cancelSetupKb); return true; }
    const column=s.stage==="rename" ? "name" : "description";
    try {
      await env.DB.prepare("UPDATE courses SET "+column+"=?,updated_at=datetime('now') WHERE id=?")
        .bind(text.slice(0,s.stage==="rename"?70:500),s.course_id).run();
      await env.DB.prepare("DELETE FROM admin_course_sessions WHERE admin_id=?").bind(adminId).run();
      await sendMessage(env,chatId,"✅ Plan updated.",kb([[{text:"⚙️ Back to plan",callback_data:"course:view:"+s.course_id}]]));
    } catch { await sendMessage(env,chatId,"Could not update. The plan name may already exist."); }
    return true;
  }
  if (s.stage==="welcome_media") {
    let type=null,fileId=null;
    if (message.photo?.length) { type="photo"; fileId=message.photo[message.photo.length-1].file_id; }
    else if (message.animation) { type="animation"; fileId=message.animation.file_id; }
    else if (message.video) { type="video"; fileId=message.video.file_id; }
    if (!type) { await sendMessage(env,chatId,"Send a photo, GIF or video for this plan welcome.",cancelSetupKb); return true; }
    await env.DB.prepare("UPDATE admin_course_sessions SET stage='welcome_text',draft_welcome_media_type=?,draft_welcome_media_file_id=? WHERE admin_id=?").bind(type,fileId,adminId).run();
    await sendMessage(env,chatId,"Now send the welcome caption/text for this plan.",cancelSetupKb);
    return true;
  }
  if (s.stage==="welcome_text") {
    if (!text) { await sendMessage(env,chatId,"Send welcome text.",cancelSetupKb); return true; }
    await env.DB.prepare("UPDATE courses SET welcome_media_type=?,welcome_media_file_id=?,welcome_text=?,updated_at=datetime('now') WHERE id=?")
      .bind(s.draft_welcome_media_type,s.draft_welcome_media_file_id,text.slice(0,3000),s.course_id).run();
    await env.DB.prepare("DELETE FROM admin_course_sessions WHERE admin_id=?").bind(adminId).run();
    await sendMessage(env,chatId,"✅ Plan welcome saved.",kb([[{text:"⚙️ Plan settings",callback_data:"course:view:"+s.course_id}]]));
    return true;
  }
  return false;
}

export async function handleCourseAdminCallback(query, env) {
  const adminId=String(query.from?.id || "");
  if (!owner(adminId,env)) return false;
  const data=String(query.data || "");
  const chatId=query.message?.chat?.id;
  if (!chatId || !data.startsWith("course:")) return false;
  const p=data.split(":");
  const action=p[1], id=Number(p[2]);
  if (action==="list") { await dashboard(env,chatId); return true; }
  if (action==="cancelsetup") {
    await env.DB.prepare("DELETE FROM admin_course_sessions WHERE admin_id=?").bind(adminId).run();
    await sendMessage(env,chatId,"✖️ Setup cancelled. No pending plan changes were saved.");
    await dashboard(env,chatId);
    return true;
  }
  if (action==="add") {
    await setStage(env,adminId,"new_name");
    await sendMessage(env,chatId,"Send the new plan name. Example: Java Masterclass",cancelSetupKb);
    return true;
  }
  if (!Number.isInteger(id) || id<1) return true;
  if (action==="view") { await viewCourse(env,chatId,id); return true; }
  if (action==="upload") {
    const channels = await env.DB.prepare(
      "SELECT id,channel_id,channel_title FROM course_channels WHERE course_id=? AND active=1 ORDER BY id"
    ).bind(id).all();
    const rows = channels.results || [];
    if (!rows.length) {
      await sendMessage(env, chatId, "Connect an active private Telegram channel to this plan before uploading videos.");
      return true;
    }
    if (rows.length === 1) {
      await startVideoUpload(env, adminId, chatId, id, rows[0].id);
      return true;
    }
    await sendMessage(env, chatId, "Choose which channel should store this bulk upload:", kb(
      rows.map(row => [{text:"📡 "+String(row.channel_title || row.channel_id).slice(0,45),callback_data:"course:uploadchannel:"+id+":"+row.id}])
    ));
    return true;
  }
  if (action==="uploadchannel") {
    const channelRowId = Number(p[3]);
    if (!Number.isInteger(channelRowId) || channelRowId < 1) return true;
    await startVideoUpload(env, adminId, chatId, id, channelRowId);
    return true;
  }
  if (action==="channel" || action==="plan" || action==="rename" || action==="desc" || action==="welcome") {
    const stage={channel:"channel",plan:"plan",rename:"rename",desc:"description",welcome:"welcome_media"}[action];
    await setStage(env,adminId,stage,id);
    const prompt={channel:"Choose a Telegram channel from your chat list using the button below. The bot must be granted administrator access. You can also send a channel ID or public @username.",plan:"Send subscription option as: Name | price in ₹ | duration in days. Example: Monthly | 99 | 30",rename:"Send the new plan name.",description:"Send the new plan description.",welcome:"Send the welcome photo, GIF or video."}[action];
    await sendMessage(env,chatId,prompt,action==="channel"?channelPickerKb:cancelSetupKb);
    return true;
  }
  if (action==="planedit") {
    const planId=id, courseId=Number(p[3]);
    if (!Number.isInteger(courseId) || courseId<1) return true;
    await env.DB.prepare("INSERT INTO admin_course_sessions(admin_id,stage,course_id,draft_name,updated_at) VALUES (?,'plan_edit',?,?,datetime('now')) ON CONFLICT(admin_id) DO UPDATE SET stage='plan_edit',course_id=excluded.course_id,draft_name=excluded.draft_name,updated_at=datetime('now')")
      .bind(adminId,courseId,String(planId)).run();
    await sendMessage(env,chatId,"Send updated subscription option as: Name | price in ₹ | duration in days");
    return true;
  }
  if (action==="channeltoggle") {
    const channelRowId=id, courseId=Number(p[3]);
    if (!Number.isInteger(courseId) || courseId<1) return true;
    await env.DB.prepare("UPDATE course_channels SET active=CASE active WHEN 1 THEN 0 ELSE 1 END WHERE id=? AND course_id=?").bind(channelRowId,courseId).run();
    await viewCourse(env,chatId,courseId); return true;
  }
  if (action==="welcomeclear") {
    await env.DB.prepare("UPDATE courses SET welcome_media_type=NULL,welcome_media_file_id=NULL,welcome_text=NULL,updated_at=datetime('now') WHERE id=?").bind(id).run();
    await viewCourse(env,chatId,id); return true;
  }
  if (action==="channelremove") {
    const rowId=id, courseId=Number(p[3]);
    if (!Number.isInteger(courseId) || courseId<1) return true;
    await env.DB.prepare("UPDATE course_channels SET active=0 WHERE id=? AND course_id=?").bind(rowId,courseId).run();
    await viewCourse(env,chatId,courseId); return true;
  }
  if (action==="plantoggle") {
    const planId=id, courseId=Number(p[3]);
    if (!Number.isInteger(courseId) || courseId<1) return true;
    await env.DB.prepare("UPDATE plans SET active=CASE active WHEN 1 THEN 0 ELSE 1 END WHERE id=? AND course_id=?").bind(planId,courseId).run();
    await viewCourse(env,chatId,courseId); return true;
  }
  if (action==="toggle") {
    await env.DB.prepare("UPDATE courses SET active=CASE active WHEN 1 THEN 0 ELSE 1 END,updated_at=datetime('now') WHERE id=?").bind(id).run();
    await viewCourse(env,chatId,id); return true;
  }
  if (action==="delete") {
    await env.DB.prepare("UPDATE courses SET active=0,updated_at=datetime('now') WHERE id=?").bind(id).run();
    await env.DB.prepare("UPDATE course_channels SET active=0 WHERE course_id=?").bind(id).run();
    await env.DB.prepare("UPDATE plans SET active=0 WHERE course_id=?").bind(id).run();
    await sendMessage(env,chatId,"📦 Plan archived. It is hidden from users; historical payments, subscriptions and videos are preserved. You can re-enable it from the plan list.");
    await dashboard(env,chatId); return true;
  }
  if (action==="deleteconfirm") {
    const course=await env.DB.prepare("SELECT id,name FROM courses WHERE id=?").bind(id).first();
    if (!course) { await sendMessage(env,chatId,"Plan not found."); return true; }
    const history=await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM payments p LEFT JOIN plans pl ON pl.id=p.plan_id WHERE p.course_id=? OR pl.course_id=?"
    ).bind(id,id).first();
    const subs=await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM subscriptions s LEFT JOIN payments p ON p.id=s.payment_id LEFT JOIN plans pl ON pl.id=p.plan_id WHERE s.course_id=? OR p.course_id=? OR pl.course_id=?"
    ).bind(id,id,id).first();
    if (Number(history?.n || 0)>0 || Number(subs?.n || 0)>0) {
      await sendMessage(env,chatId,"⚠️ This plan has payment or subscription history. Permanent deletion is blocked to protect financial records. Use Archive plan instead; it hides the plan from users and preserves history.");
      await viewCourse(env,chatId,id); return true;
    }
    await sendMessage(env,chatId,"⚠️ Permanently delete <b>"+String(course.name).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")+"</b>? This removes its videos, channels, plans and trial balances. This cannot be undone.",{
      parse_mode:"HTML",
      reply_markup:{inline_keyboard:[
        [{text:"🗑 Yes, delete permanently",callback_data:"course:deletefinal:"+id}],
        [{text:"Cancel",callback_data:"course:deletecancel:"+id}]
      ]}
    });
    return true;
  }
  if (action==="deletecancel") {
    await viewCourse(env,chatId,id); return true;
  }
  if (action==="deletefinal") {
    const course=await env.DB.prepare("SELECT id,name FROM courses WHERE id=?").bind(id).first();
    if (!course) { await sendMessage(env,chatId,"Plan not found."); return true; }
    const history=await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM payments p LEFT JOIN plans pl ON pl.id=p.plan_id WHERE p.course_id=? OR pl.course_id=?"
    ).bind(id,id).first();
    const subs=await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM subscriptions s LEFT JOIN payments p ON p.id=s.payment_id LEFT JOIN plans pl ON pl.id=p.plan_id WHERE s.course_id=? OR p.course_id=? OR pl.course_id=?"
    ).bind(id,id,id).first();
    if (Number(history?.n || 0)>0 || Number(subs?.n || 0)>0) {
      await sendMessage(env,chatId,"Permanent deletion blocked: payment or subscription history exists. Archive this plan instead.");
      await viewCourse(env,chatId,id); return true;
    }
    try {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM user_course_selection WHERE course_id=?").bind(id),
        env.DB.prepare("DELETE FROM course_trials WHERE course_id=?").bind(id),
        env.DB.prepare("DELETE FROM admin_course_sessions WHERE course_id=?").bind(id),
        env.DB.prepare("DELETE FROM course_channels WHERE course_id=?").bind(id),
        env.DB.prepare("DELETE FROM videos WHERE course_id=?").bind(id),
        env.DB.prepare("DELETE FROM plans WHERE course_id=?").bind(id),
        env.DB.prepare("DELETE FROM courses WHERE id=?").bind(id)
      ]);
      await sendMessage(env,chatId,"🗑 Plan permanently deleted. Its videos, channel mappings, subscription options and trial balances were removed.");
      await dashboard(env,chatId);
    } catch (e) {
      console.error("Permanent plan deletion failed:",e);
      await sendMessage(env,chatId,"Could not permanently delete this plan because related records still exist. The plan has not been intentionally archived; review the database references and use Archive plan to hide it safely.");
    }
    return true;
  }
  return true;
}
