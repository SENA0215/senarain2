
const API = "https://minna-talk.onrender.com";

const $ = s => document.querySelector(s);

let me = JSON.parse(localStorage.getItem("mt_me") || "null");
let activeRoom = null;
let rooms = [];
let friends = [];
let pc = null;
let currentCall = null;
let callPoll = null;
let receipts = [];

const modal = $("#modal");

async function ask(title, label, placeholder = "") {
  return new Promise(resolve => {
    $("#modalTitle").textContent = title;
    $("#modalBody").innerHTML =
      `<label>${label}<input id="modalInput" placeholder="${placeholder.replaceAll('"', "&quot;")}"></label>`;

    $("#modalOk").onclick = e => {
      e.preventDefault();
      const v = $("#modalInput").value.trim();
      modal.close();
      resolve(v);
    };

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
    alert(e.message);
    return null;
  }
}

function setView(v) {
  document.querySelectorAll(".view").forEach(x =>
    x.classList.remove("active")
  );

  $("#" + v).classList.add("active");

  document.querySelectorAll(".tab").forEach(x =>
    x.classList.toggle("active", x.dataset.view === v)
  );
}

document.querySelectorAll(".tab").forEach(b => {
  b.onclick = () => setView(b.dataset.view);
});

async function refresh() {
  const d = await api("/api/bootstrap");

  if (d) {
    rooms = d.rooms || [];
    friends = d.friends || [];
  } else {
    rooms = JSON.parse(localStorage.getItem("mt_rooms") || "[]");
    friends = JSON.parse(localStorage.getItem("mt_friends") || "[]");
  }

  render();
}

function persist() {
  localStorage.setItem("mt_rooms", JSON.stringify(rooms));
  localStorage.setItem("mt_friends", JSON.stringify(friends));
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

function render() {
  const q = ($("#search").value || "").toLowerCase();

  $("#chatList").innerHTML = rooms
    .filter(r => (r.name || "").toLowerCase().includes(q))
    .map(r => `
      <div class="item" data-room="${esc(r.id)}">
        <div class="avatar">💬</div>
        <div class="item-main">
          <b>${esc(r.name)}</b>
          <small>${esc(r.last || "メッセージはまだありません")}</small>
        </div>
      </div>
    `).join("") || '<p class="muted">トークはまだありません。</p>';

  $("#friendList").innerHTML = friends
    .map(f => `
      <div class="item" data-friend="${esc(f.id)}">
        <div class="avatar">🙂</div>
        <div class="item-main">
          <b>${esc(f.nickname)}</b>
          <small>友だち</small>
        </div>
      </div>
    `).join("") || '<p class="muted">友だちはまだいません。</p>';

  $("#groupList").innerHTML = rooms
    .filter(r => r.group)
    .map(r => `
      <div class="item" data-room="${esc(r.id)}">
        <div class="avatar">👥</div>
        <div class="item-main">
          <b>${esc(r.name)}</b>
          <small>${esc(r.last || "グループ")}</small>
        </div>
      </div>
    `).join("") || '<p class="muted">グループはまだありません。</p>';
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

  const friend = friends.find(f =>
    String(f.id) === x.dataset.friend
  );

  if (!friend) return;

  // サーバー側で1対1トークを取得・作成
  const d = await api("/api/direct-room", {
    friendId: friend.id
  });

  if (!d?.room) {
    alert("トークを開けませんでした");
    return;
  }

  // 既存トークがあれば重複登録しない
  const index = rooms.findIndex(r =>
    r.id === d.room.id
  );

  if (index >= 0) {
    rooms[index] = {
      ...rooms[index],
      ...d.room
    };
  } else {
    rooms.unshift(d.room);
  }

  persist();
  render();

  // トークを開く
  openRoom(d.room.id);
};

  if (!d?.room) {
    alert("トークを作成できませんでした");
    return;
  }

  const invited = await api(
    "/api/rooms/" + d.room.id + "/invite",
    { user: friend.nickname }
  );

  rooms.unshift(d.room);
  persist();
  render();

  if (!invited) {
    alert("トークは作成されましたが、招待できませんでした。");
    return;
  }

  openRoom(d.room.id);
};

async function makeRoom(name, group = false) {
  const d = await api("/api/rooms", { name, group });

  if (!d?.room) return;

  rooms.unshift(d.room);
  persist();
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

  if (d?.friend) {
    await refresh();
  }
};

$("#inviteMember").onclick = async () => {
  if (!activeRoom) return;

  const n = await ask("トークに招待", "相手のニックネーム");
  if (!n) return;

  const d = await api(
    "/api/rooms/" + activeRoom.id + "/invite",
    { user: n }
  );

  if (d) alert(n + "を招待しました");
};

async function openRoom(id) {
  activeRoom = rooms.find(r => r.id === id);
  if (!activeRoom) return;

  $("#roomTitle").textContent = activeRoom.name;
  setView("room");

  await api("/api/rooms/" + id + "/read", {});
  await loadMessages();

  if (window.roomPoll) clearInterval(window.roomPoll);

  window.roomPoll = setInterval(async () => {
    await loadMessages();
    await api("/api/rooms/" + id + "/read", {});
  }, 4000);
}

async function loadMessages() {
  if (!activeRoom) return;

  const d = await api(
    "/api/rooms/" + activeRoom.id + "/messages"
  );

  const msgs = d?.messages || activeRoom.messages || [];

  const rd = await api(
    "/api/rooms/" + activeRoom.id + "/read",
    {}
  );

  receipts = rd?.receipts || [];

  const otherRead = receipts.some(x =>
    x.nickname !== me.nickname
  );

  $("#messages").innerHTML = msgs.map(m => `
    <div class="bubble ${m.userId === me.id ? "mine" : ""}">
      ${m.image
        ? `<img src="${m.image}" alt="画像">`
        : esc(m.text || "")
      }
      <small>
        ${esc(m.nickname || "ユーザー")} ·
        ${new Date(m.createdAt || Date.now()).toLocaleTimeString(
          "ja-JP",
          { hour: "2-digit", minute: "2-digit" }
        )}
      </small>
      ${m.userId === me.id && otherRead
        ? '<div class="receipt">既読</div>'
        : ""
      }
    </div>
  `).join("");

  $("#messages").scrollTop = $("#messages").scrollHeight;
}

async function send(text, image) {
  if (!activeRoom) return;

  const d = await api(
    "/api/rooms/" + activeRoom.id + "/messages",
    { text, image }
  );

  if (!d?.message) return;

  activeRoom.messages = activeRoom.messages || [];
  activeRoom.messages.push(d.message);
  activeRoom.last = text || "画像";

  persist();
  $("#messageInput").value = "";

  await loadMessages();
  render();
}

$("#send").onclick = () => {
  const t = $("#messageInput").value.trim();
  if (t) send(t);
};

$("#messageInput").addEventListener("keydown", e => {
  if (e.key === "Enter") $("#send").click();
});

$("#emoji").onclick = () => {
  $("#messageInput").value += "😊";
  $("#messageInput").focus();
};

document.querySelectorAll("[data-stamp]").forEach(b => {
  b.onclick = () => send(b.dataset.stamp);
});

$("#imageFile").onchange = e => {
  const f = e.target.files[0];
  if (!f) return;

  if (f.size > 1_000_000) {
    alert("画像は1MB以下にしてください");
    return;
  }

  const rd = new FileReader();
  rd.onload = () => send("", rd.result);
  rd.readAsDataURL(f);
  e.target.value = "";
};

$("#back").onclick = () => {
  clearInterval(window.roomPoll);
  setView("chats");
  refresh();
};

$("#roomInfo").onclick = () => {
  alert("トーク名：" + activeRoom?.name);
};

$("#search").oninput = render;

$("#saveProfile").onclick = () => {
  const n = $("#nickname").value.trim();
  if (!n) return alert("ニックネームを入力してください");

  me.nickname = n;
  localStorage.setItem("mt_me", JSON.stringify(me));
  $("#meLabel").textContent = n;
  alert("保存しました");
};

$("#logout").onclick = () => {
  if (confirm("この端末のログイン情報を消しますか？")) {
    localStorage.removeItem("mt_me");
    location.reload();
  }
};

function notify(title, body) {
  if ("Notification" in window &&
      Notification.permission === "granted") {
    new Notification(title, { body });
  }
}

let seenCalls = new Set();

async function checkIncoming() {
  const d = await api("/api/bootstrap");

  for (const c of d?.incomingCalls || []) {
    if (!seenCalls.has(c.id)) {
      seenCalls.add(c.id);

      notify(
        "着信：" + c.nickname,
        c.kind === "video" ? "ビデオ通話" : "音声通話"
      );

      if (confirm(
        c.nickname + "から" +
        (c.kind === "video" ? "ビデオ" : "音声") +
        "通話です。応答しますか？"
      )) {
        answerCall(c.id, c.kind);
      }
    }
  }
}

async function startCall(kind) {
  if (!activeRoom) return;

  const d = await api(
    "/api/rooms/" + activeRoom.id + "/calls",
    { kind }
  );

  if (!d?.call) return;

  await setupPeer(kind, true, d.call.id);
}

async function setupPeer(kind, caller, id) {
  try {
    currentCall = id;

    pc = new RTCPeerConnection({
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" }
      ]
    });

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: kind === "video"
    });

    stream.getTracks().forEach(t => pc.addTrack(t, stream));

    showCallUI(kind, stream, true);

    pc.ontrack = e => attachRemote(e.streams[0], kind);

    pc.onicecandidate = e => {
      if (e.candidate) {
        api("/api/calls/" + id, {
          payload: {
            type: "candidate",
            candidate: e.candidate
          }
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (["failed", "disconnected", "closed"].includes(
        pc.connectionState
      )) {
        endCall(false);
      }
    };

    if (caller) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      await api("/api/calls/" + id, {
        payload: { type: "offer", sdp: offer }
      });
    }

    if (callPoll) clearInterval(callPoll);

    callPoll = setInterval(
      () => pollCall(id, caller, kind),
      1000
    );
  } catch (e) {
    alert(
      "通話を開始できません。マイク・カメラの許可とHTTPS接続を確認してください。"
    );

    await endCall(false);
  }
}

function showCallUI(kind, stream, local) {
  const box = $("#callStatus");
  box.hidden = false;

  box.innerHTML = `
    <b>${kind === "video" ? "ビデオ通話中" : "音声通話中"}</b>
    <div class="call-videos">
      <video id="localVideo" autoplay muted playsinline
        style="width:42%;max-height:130px"></video>
      <video id="remoteVideo" autoplay playsinline
        style="width:52%;max-height:180px"></video>
    </div>
    <button id="muteCall">🎙 ミュート</button>
    <button id="cameraCall">📷 カメラ</button>
    <button id="endCall" class="end">通話終了</button>
  `;

  const lv = $("#localVideo");

  if (lv) {
    lv.srcObject = stream;
    lv.style.display = kind === "video" ? "block" : "none";
  }

  $("#muteCall").onclick = () => {
    const t = stream.getAudioTracks()[0];

    if (t) {
      t.enabled = !t.enabled;
      $("#muteCall").textContent =
        t.enabled ? "🎙 ミュート" : "🔇 ミュート解除";
    }
  };

  $("#cameraCall").onclick = () => {
    const t = stream.getVideoTracks()[0];

    if (t) {
      t.enabled = !t.enabled;
      $("#cameraCall").textContent =
        t.enabled ? "📷 カメラ" : "🚫 カメラ停止";
    }
  };

  $("#endCall").onclick = () => endCall(true);
}

function attachRemote(stream, kind) {
  const v = $("#remoteVideo");

  if (v) {
    v.srcObject = stream;
    v.style.display = kind === "video" ? "block" : "none";
  }
}

async function pollCall(id, caller, kind) {
  const d = await api("/api/calls/" + id);

  if (!d?.call || d.call.status === "ended") {
    endCall(false);
    return;
  }

  for (const s of d.signals || []) {
    const p = s.payload;

    if (p.type === "offer" && !caller) {
      await pc.setRemoteDescription(p.sdp);

      const a = await pc.createAnswer();
      await pc.setLocalDescription(a);

      await api("/api/calls/" + id, {
        payload: { type: "answer", sdp: a }
      });
    } else if (p.type === "answer" && caller) {
      await pc.setRemoteDescription(p.sdp);
    } else if (p.type === "candidate" && p.candidate) {
      try {
        await pc.addIceCandidate(p.candidate);
      } catch (e) {}
    }
  }
}

async function answerCall(id, kind) {
  await api("/api/calls/" + id, { action: "accept" });
  await setupPeer(kind, false, id);
}

async function endCall(notifyPeer) {
  if (callPoll) clearInterval(callPoll);
  callPoll = null;

  if (notifyPeer && currentCall) {
    await api("/api/calls/" + currentCall, {
      action: "end"
    });
  }

  if (pc) {
    pc.getSenders().forEach(s => s.track?.stop());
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
    const nick = await ask(
      "ようこそ！",
      "ニックネーム",
      "例：たっくん"
    );

    const result = await api("/api/guest", {
      nickname: nick || "ゲスト" + Math.floor(Math.random() * 9000 + 1000)
    });

    if (!result?.token || !result?.user?.id) {
      alert("ゲスト登録に失敗しました。Renderのデータベース接続を確認してください。");
      return;
    }

    me = {
      nickname: result.user.nickname,
      token: result.token,
      id: result.user.id
    };

    localStorage.setItem("mt_me", JSON.stringify(me));
  }

  $("#meLabel").textContent = me.nickname;
  $("#nickname").value = me.nickname;

  await refresh();

  if ("Notification" in window &&
      Notification.permission === "default") {
    const n = document.createElement("button");
    n.textContent = "🔔 通知を有効にする";

    n.onclick = async () => {
      const p = await Notification.requestPermission();
      n.remove();

      if (p === "granted") {
        notify("通知を有効にしました", "新着メッセージをお知らせします");
      }
    };

    $("#profile").append(n);
  }

  setInterval(checkIncoming, 5000);
}

boot();
