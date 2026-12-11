const https = require("https");
const User = require("../models/User");

/**
 * Send push notifications via Expo Push Service (when device ExpoPushTokens exist)
 */
function postExpoPushBatch(messages) {
  return new Promise((resolve) => {
    if (!Array.isArray(messages) || messages.length === 0) return resolve([]);
    const payload = JSON.stringify(messages);
    const req = https.request(
      {
        hostname: "exp.host",
        path: "/--/api/v2/push/send",
        method: "POST",
        headers: {
          Accept: "application/json",
          "Accept-Encoding": "gzip, deflate",
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
        },
        timeout: 6000,
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve(data));
      }
    );
    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.write(payload);
    req.end();
  });
}

async function sendPushToUsers(userIds = [], { title, body, data = {}, isEmergency = false } = {}) {
  try {
    const cleanIds = [...new Set((userIds || []).map((id) => String(id)).filter(Boolean))];
    if (!cleanIds.length) return { sent: 0 };

    const users = await User.find({
      _id: { $in: cleanIds },
      accountStatus: "active",
      "preferences.notifications": { $ne: false },
      pushTokens: { $exists: true, $ne: [] },
    })
      .select("pushTokens")
      .lean();

    const tokens = [];
    for (const u of users) {
      for (const tok of u.pushTokens || []) {
        if (typeof tok === "string" && tok.startsWith("ExponentPushToken")) {
          tokens.push(tok);
        }
      }
    }
    if (!tokens.length) return { sent: 0 };

    const messages = tokens.map((to) => ({
      to,
      sound: "default",
      title: String(title || "RakshaSetu Alert"),
      body: String(body || "New safety update."),
      data,
      priority: isEmergency ? "high" : "default",
      channelId: isEmergency ? "rakshasetu_emergency" : "rakshasetu_alerts",
    }));

    for (let i = 0; i < messages.length; i += 50) {
      await postExpoPushBatch(messages.slice(i, i + 50));
    }
    return { sent: messages.length };
  } catch (_) {
    return { sent: 0 };
  }
}

async function sendPushToAllTourists(payload) {
  try {
    const tourists = await User.find({
      role: "user",
      accountStatus: "active",
      pushTokens: { $exists: true, $ne: [] },
    })
      .select("_id")
      .lean();
    return sendPushToUsers(
      tourists.map((t) => t._id),
      payload
    );
  } catch (_) {
    return { sent: 0 };
  }
}

module.exports = {
  sendPushToUsers,
  sendPushToAllTourists,
};
