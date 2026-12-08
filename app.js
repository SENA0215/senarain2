const API = "https://minna-talk.onrender.com";
const $ = s => document.querySelector(s);

let me = JSON.parse(localStorage.getItem("mt_me") || "null");
let activeRoom = null;
let rooms = [];
let friends = [];
let pc = null;
let localStream = null;
let currentCall = null;
let callPoll = null;
let receipts = [];
let replyTarget = null;
let roomPoll = null;
let seenCalls = new Set();

const modal = $("#modal");

async function ask(title, label, placeholder = "") {
  return new Promise(resolve => {
    $("#modalTitle").textContent = title;
    $("#modalBody").innerHTML =
      `<label>${esc(label)}<input id="modalInput" placeholder="${esc(placeholder)}" maxlength="80"></label>`;
    let finished = false;
    const done = value => {
      if (finished) return;
      finished = true;
      modal.close();
      resolve(value);
    };
    $("#modalOk").onclick = e => {
      e.preventDefault();
      done($("#modalInput").value.trim());
    };
    modal.addEventListener("close", () => done(""), { once: true });
    modal.showModal();
    $("#modalInput").focus();
  });
}

async function api(path, body) {
  try {
    const r = await fetch(API + path, {
      method: body !== undefined ? "POST" : "GET",
      headers: {
        "content-type": "application/json",
        "authorization": "Bearer " + (me?.token || "")
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const d = await r.json();
    if (!r.ok) throw Error(d.error || "通信エラー");
    return d;
  } catch (e) {
    console.error(path, e);
    alert(e.message || "通信エラー");
    return null;
  }
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function setView(v) {
  document.querySelectorAll(".view").forEach(x => x.classList.remove("active"));
  $("#" + v).classList.add("active");
  document.querySelectorAll(".tab").forEach(x =>
    x.classList.toggle("active", x.dataset.view === v)
  );
}

document.querySelectorAll(".tab").forEach(b => {
  b.onclick = () => setView(b.dataset.view);
});

function avatarMarkup(src) {
  return src ? `<img src="${src}" alt="">` : "🙂";
}

async function refresh() {
  const d = await api("/api/bootstrap");
  if (d) {
    rooms = d.rooms || [];
    friends = d.friends || [];
  }
  render();
}

function render() {
  const q = ($("#search").value || "").toLowerCase();
  $("#chatList").innerHTML = rooms
    .filter(r => (r.name || "").toLowerCase().includes(q))
    .map(r => `
      <div class="item" data-room="${esc(r.id)}">
        <div class="avatar">${r.group ? "👥" : "💬"}</div>
        <div class="item-main"><b>${esc(r.name)}</b>
          <small>${esc(r.last || "メッセージはまだありません")}</small></div>
      </div>`).join("") || '<p class="muted">トークはまだありません。</p>';

  $("#friendList").innerHTML = friends.map(f => `
    <div class="item" data-friend="${esc(f.id)}">
      <div class="avatar">${avatarMarkup(f.avatar)}</div>
      <div class="item-main"><b>${esc(f.nickname)}</b>
        <small>${esc(f.statusMessage || "友だち")}</small></div>
    </div>`).join("") || '<p class="muted">友だちはまだいません。</p>';

  $("#groupList").innerHTML = rooms.filter(r => r.group).map(r => `
    <div class="item" data-room="${esc(r.id)}">
      <div class="avatar">👥</div>
      <div class="item-main"><b>${esc(r.name)}</b>
        <small>${esc(r.last || "グループ")}</small></div>
    </div>`).join("") || '<p class="muted">グループはまだありません。</p>';
}

$("#chatList").onclick = e => {
  const x = e.target.closest("[data-room]");
  if (x) openRoom(x.dataset.room);
};
$("#groupList").onclick = e => {
  const x = e.target.closest("[data-room]");
  if (x) openRoom(x.dataset.room);
};

$("#friendList").onclick = async e => {
  const x = e.target.closest("[data-friend]");
  if (!x) return;
  const friend = friends.find(f => String(f.id) === x.dataset.friend);
  if (!friend) return;
  const d = await api("/api/direct-room", { friendId: friend.id });
  if (!d?.room) return;
  const index = rooms.findIndex(r => r.id === d.room.id);
  if (index >= 0) rooms[index] = { ...rooms[index], ...d.room };
  else rooms.unshift(d.room);
  render();
  openRoom(d.room.id);
};

async function makeRoom(name, group = false) {
  const d = await api("/api/rooms", { name, group });
  if (!d?.room) return;
  rooms.unshift(d.room);
  render();
  openRoom(d.room.id);
}

$("#newChat").onclick = async () => {
  const n = await ask("新しいトーク", "トーク名または相手の名前");
  if (n) makeRoom(n);
};
$("#newGroup").onclick = async () => {
  const n = await ask("グループ作成", "グループ名");
  if (n) makeRoom(n, true);
};
$("#addFriend").onclick = async () => {
  const n = await ask("友だち追加", "相手のニックネーム");
  if (!n) return;
  const d = await api("/api/friends", { userId: n });
  if (d?.friend) await refresh();
};
$("#inviteMember").onclick = async () => {
  if (!activeRoom) return;
  const n = await ask("トークに招待", "相手のニックネーム");
  if (!n) return;
  const d = await api(`/api/rooms/${encodeURIComponent(activeRoom.id)}/invite`, { user: n });
  if (d) alert(n + "を招待しました");
};

async function applyWallpaper() {
  if (!activeRoom) return;
  const d = await api(`/api/rooms/${encodeURIComponent(activeRoom.id)}/settings`);
  const area = $("#messages");
  area.style.backgroundImage = d?.wallpaper ? `url("${d.wallpaper}")` : "";
}

async function openRoom(id) {
  activeRoom = rooms.find(r => r.id === id);
  if (!activeRoom) return;
  clearInterval(roomPoll);
  clearReply();
  $("#roomTitle").textContent = activeRoom.name;
  setView("room");
  await api(`/api/rooms/${encodeURIComponent(id)}/read`, {});
  await applyWallpaper();
  await loadMessages();
  roomPoll = setInterval(async () => {
    if (!activeRoom || activeRoom.id !== id) return;
    await loadMessages();
    await api(`/api/rooms/${encodeURIComponent(id)}/read`, {});
  }, 5000);
}

function renderMessages(msgs) {
  const latestOwn = [...msgs].reverse().find(m => m.userId === me.id);
  const latestOwnId = latestOwn?.id;
  const otherReceipts = latestOwn
    ? receipts.filter(x =>
        x.userId !== me.id &&
        new Date(x.lastReadAt).getTime() >= new Date(latestOwn.createdAt).getTime()
      )
    : [];

  $("#messages").innerHTML = msgs.map(m => {
    const mine = m.userId === me.id;
    const reply = m.replyToId ? `
      <div class="reply-quote"><b>${esc(m.replyNickname || "返信元")}</b>
      ${esc(m.replyText || (m.replyImage ? "画像" : "メッセージ"))}</div>` : "";
    const content = m.image
      ? `<img src="${m.image}" alt="送信画像">`
      : esc(m.text || "");
    const readerNames = otherReceipts.map(x => x.nickname).filter(Boolean).join("、");
    const receipt = mine && m.id === latestOwnId && otherReceipts.length
      ? `<div class="receipt" title="${esc(readerNames)}">既読 ${otherReceipts.length}人：${esc(readerNames)}</div>`
      : "";
    return `<div class="bubble ${mine ? "mine" : ""}" data-message="${esc(m.id)}">
      ${reply}${content}
      <small>${esc(m.nickname || "ユーザー")} · ${new Date(m.createdAt || Date.now()).toLocaleTimeString("ja-JP",{hour:"2-digit",minute:"2-digit"})}</small>
      <div class="bubble-actions"><button class="reply-button" data-reply="${esc(m.id)}">返信</button></div>
      ${receipt}
    </div>`;
  }).join("");
  $("#messages").scrollTop = $("#messages").scrollHeight;
}

async function loadMessages() {
  if (!activeRoom) return;
  const roomId = activeRoom.id;
  const d = await api(`/api/rooms/${encodeURIComponent(roomId)}/messages`);
  if (!d) return;
  const rd = await api(`/api/rooms/${encodeURIComponent(roomId)}/read`, {});
  receipts = rd?.receipts || [];
  renderMessages(d.messages || []);
}

function setReply(message) {
  replyTarget = message;
  $("#replyPreview").hidden = false;
  $("#replyPreviewText").textContent =
    `${message.nickname || "ユーザー"}：${message.text || (message.image ? "画像" : "メッセージ")}`;
  $("#messageInput").focus();
}
function clearReply() {
  replyTarget = null;
  $("#replyPreview").hidden = true;
  $("#replyPreviewText").textContent = "";
}
$("#cancelReply").onclick = clearReply;

$("#messages").onclick = async e => {
  const button = e.target.closest("[data-reply]");
  if (!button || !activeRoom) return;
  const d = await api(`/api/rooms/${encodeURIComponent(activeRoom.id)}/messages`);
  const message = d?.messages?.find(m => m.id === button.dataset.reply);
  if (message) setReply(message);
};

async function send(text, image) {
  if (!activeRoom) return;
  const body = { text: text || "", image: image || null, replyToId: replyTarget?.id || null };
  const d = await api(`/api/rooms/${encodeURIComponent(activeRoom.id)}/messages`, body);
  if (!d?.message) return;
  activeRoom.last = text || "画像";
  $("#messageInput").value = "";
  clearReply();
  await loadMessages();
  render();
}

$("#send").onclick = () => {
  const t = $("#messageInput").value.trim();
  if (t) send(t);
};
$("#messageInput").addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("#send").click();
  }
});
$("#emoji").onclick = () => {
  $("#messageInput").value += "😊";
  $("#messageInput").focus();
};
document.querySelectorAll("[data-stamp]").forEach(b => {
  b.onclick = () => send(b.dataset.stamp);
});

function readFileAsDataURL(file, maxBytes = 1_000_000) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve(null);
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      return reject(new Error("PNG・JPG・WEBP・GIF画像を選んでください"));
    }
    if (file.size > maxBytes) return reject(new Error("画像は約1MB以下にしてください"));
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("画像を読み込めませんでした"));
    reader.readAsDataURL(file);
  });
}

$("#imageFile").onchange = async e => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const data = await readFileAsDataURL(file, 1_000_000);
    await send("", data);
  } catch (err) { alert(err.message); }
};

$("#wallpaperButton").onclick = () => $("#wallpaperFile").click();
$("#wallpaperFile").onchange = async e => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file || !activeRoom) return;
  try {
    const wallpaper = await readFileAsDataURL(file, 1_000_000);
    const d = await api(`/api/rooms/${encodeURIComponent(activeRoom.id)}/settings`, { wallpaper });
    if (d) $("#messages").style.backgroundImage = `url("${wallpaper}")`;
  } catch (err) { alert(err.message); }
};

$("#back").onclick = () => {
  clearInterval(roomPoll);
  roomPoll = null;
  activeRoom = null;
  clearReply();
  setView("chats");
  refresh();
};
$("#roomInfo").onclick = () => {
  if (!activeRoom) return;
  alert("トーク名：" + activeRoom.name + "\n既読は各メッセージの下に表示されます。");
};
$("#search").oninput = render;

// Profile
let avatarData = null;
let coverData = null;
function updateProfilePreview() {
  $("#avatarPreview").src = avatarData || me?.avatar || "";
  $("#profileCover").style.backgroundImage =
    (coverData || me?.coverImage) ? `url("${coverData || me.coverImage}")` : "";
}
$("#avatar").onchange = async e => {
  try {
    avatarData = await readFileAsDataURL(e.target.files[0], 1_000_000);
    updateProfilePreview();
  } catch (err) { alert(err.message); }
  e.target.value = "";
};
$("#coverImage").onchange = async e => {
  try {
    coverData = await readFileAsDataURL(e.target.files[0], 1_000_000);
    updateProfilePreview();
  } catch (err) { alert(err.message); }
  e.target.value = "";
};

$("#saveProfile").onclick = async () => {
  const nickname = $("#nickname").value.trim();
  if (!nickname) return alert("ニックネームを入力してください");
  const d = await api("/api/profile", {
    nickname,
    statusMessage: $("#statusMessage").value.trim(),
    avatar: avatarData !== null ? avatarData : (me.avatar || null),
    coverImage: coverData !== null ? coverData : (me.coverImage || null)
  });
  if (!d?.profile) return;
  me = { ...me, ...d.profile };
  localStorage.setItem("mt_me", JSON.stringify(me));
  $("#meLabel").textContent = me.nickname;
  avatarData = null;
  coverData = null;
  updateProfilePreview();
  alert("プロフィールを保存しました");
  await refresh();
};

$("#logout").onclick = () => {
  if (confirm("この端末のログイン情報を消しますか？")) {
    localStorage.removeItem("mt_me");
    localStorage.removeItem("mt_rooms");
    localStorage.removeItem("mt_friends");
    location.reload();
  }
};

function notify(title, body) {
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification(title, { body });
  }
}

async function checkIncoming() {
  const d = await api("/api/bootstrap");
  for (const c of d?.incomingCalls || []) {
    if (seenCalls.has(c.id)) continue;
    seenCalls.add(c.id);
    notify("着信：" + c.nickname, c.kind === "video" ? "ビデオ通話" : "音声通話");
    if (confirm(c.nickname + "から" + (c.kind === "video" ? "ビデオ" : "音声") + "通話です。応答しますか？")) {
      answerCall(c.id, c.kind);
    } else {
      await api(`/api/calls/${encodeURIComponent(c.id)}`, { action: "end" });
    }
  }
}

async function startCall(kind) {
  if (!activeRoom) return;
  const d = await api(`/api/rooms/${encodeURIComponent(activeRoom.id)}/calls`, { kind });
  if (!d?.call) return;
  await setupPeer(kind, true, d.call.id);
}

async function setupPeer(kind, caller, id) {
  try {
    currentCall = id;
    pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
    });
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: true, video: kind === "video"
    });
    localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
    showCallUI(kind, localStream);
    pc.ontrack = e => attachRemote(e.streams[0], kind);
    pc.onicecandidate = e => {
      if (e.candidate) {
        api(`/api/calls/${encodeURIComponent(id)}`, {
          payload: { type: "candidate", candidate: e.candidate }
        });
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc && ["failed", "disconnected", "closed"].includes(pc.connectionState)) {
        endCall(false);
      }
    };

    if (caller) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await api(`/api/calls/${encodeURIComponent(id)}`, {
        payload: { type: "offer", sdp: offer }
      });
    }
    if (callPoll) clearInterval(callPoll);
    callPoll = setInterval(() => pollCall(id, caller, kind), 1000);
  } catch (e) {
    console.error(e);
    alert("通話を開始できません。HTTPS接続とマイク・カメラの許可を確認してください。");
    await endCall(false);
  }
}

function showCallUI(kind, stream) {
  const box = $("#callStatus");
  box.hidden = false;
  box.innerHTML = `
    <b>${kind === "video" ? "ビデオ通話中" : "音声通話中"}</b>
    <div class="call-videos">
      <video id="localVideo" autoplay muted playsinline style="width:42%;max-height:130px"></video>
      <video id="remoteVideo" autoplay playsinline style="width:52%;max-height:180px"></video>
    </div>
    <button id="muteCall">🎙 ミュート</button>
    <button id="cameraCall">📷 カメラ</button>
    <button id="endCall" class="end">通話終了</button>`;
  const lv = $("#localVideo");
  lv.srcObject = stream;
  lv.style.display = kind === "video" ? "block" : "none";
  $("#muteCall").onclick = () => {
    const track = stream.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    $("#muteCall").textContent = track.enabled ? "🎙 ミュート" : "🔇 ミュート解除";
  };
  $("#cameraCall").onclick = () => {
    const track = stream.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    $("#cameraCall").textContent = track.enabled ? "📷 カメラ" : "🚫 カメラ停止";
  };
  $("#endCall").onclick = () => endCall(true);
}

function attachRemote(stream, kind) {
  const video = $("#remoteVideo");
  if (video) {
    video.srcObject = stream;
    video.style.display = kind === "video" ? "block" : "none";
  }
}

async function pollCall(id, caller, kind) {
  const d = await api(`/api/calls/${encodeURIComponent(id)}`);
  if (!d?.call || d.call.status === "ended") {
    await endCall(false);
    return;
  }
  for (const signal of d.signals || []) {
    const p = signal.payload;
    try {
      if (p.type === "offer" && !caller && !pc.currentRemoteDescription) {
        await pc.setRemoteDescription(p.sdp);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await api(`/api/calls/${encodeURIComponent(id)}`, {
          payload: { type: "answer", sdp: answer }
        });
      } else if (p.type === "answer" && caller && !pc.currentRemoteDescription) {
        await pc.setRemoteDescription(p.sdp);
      } else if (p.type === "candidate" && p.candidate) {
        await pc.addIceCandidate(p.candidate);
      }
    } catch (e) {
      console.warn("通話シグナル処理:", e);
    }
  }
}

async function answerCall(id, kind) {
  const accepted = await api(`/api/calls/${encodeURIComponent(id)}`, { action: "accept" });
  if (accepted) await setupPeer(kind, false, id);
}

async function endCall(notifyPeer) {
  if (callPoll) clearInterval(callPoll);
  callPoll = null;
  if (notifyPeer && currentCall) {
    await api(`/api/calls/${encodeURIComponent(currentCall)}`, { action: "end" });
  }
  if (localStream) {
    localStream.getTracks().forEach(track => track.stop());
    localStream = null;
  }
  if (pc) {
    pc.close();
    pc = null;
  }
  currentCall = null;
  $("#callStatus").hidden = true;
  $("#callStatus").innerHTML = "";
}

$("#voiceCall").onclick = () => startCall("audio");
$("#videoCall").onclick = () => startCall("video");

async function boot() {
  if (me && String(me.token || "").startsWith("local-")) {
    localStorage.removeItem("mt_me");
    me = null;
  }
  if (!me) {
    const nick = await ask("ようこそ！", "ニックネーム", "例：ゲスト");
    const result = await api("/api/guest", {
      nickname: nick || "ゲスト" + Math.floor(Math.random() * 9000 + 1000)
    });
    if (!result?.token || !result?.user?.id) {
      alert("ゲスト登録に失敗しました。Renderのデータベース接続を確認してください。");
      return;
    }
    me = { nickname: result.user.nickname, token: result.token, id: result.user.id };
    localStorage.setItem("mt_me", JSON.stringify(me));
  }

  const profileData = await api("/api/profile");
  if (profileData?.profile) {
    me = { ...me, ...profileData.profile };
    localStorage.setItem("mt_me", JSON.stringify(me));
  }

  $("#meLabel").textContent = me.nickname;
  $("#nickname").value = me.nickname || "";
  $("#statusMessage").value = me.statusMessage || "";
  updateProfilePreview();
  await refresh();

  if ("Notification" in window && Notification.permission === "default") {
    const button = document.createElement("button");
    button.textContent = "🔔 通知を有効にする";
    button.className = "primary";
    button.onclick = async () => {
      const permission = await Notification.requestPermission();
      button.remove();
      if (permission === "granted") notify("通知を有効にしました", "着信をお知らせします");
    };
    $("#profile").append(button);
  }
  setInterval(checkIncoming, 7000);
}

boot();
