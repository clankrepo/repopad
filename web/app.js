const $ = (id) => document.getElementById(id);
/** Builds elements with textContent only: repo and coin names come from strangers. */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
  }
  n.append(...kids.flat().filter((x) => x != null && x !== false));
  return n;
}
async function api(path, body) {
  const r = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const v = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(v.error ?? "Something went wrong. Please try again.");
  return v;
}
function eth(wei) {
  const w = BigInt(wei);
  if (w === 0n) return "0 ETH";
  const n = Number(w) / 1e18;
  return n < 0.0001 ? "<0.0001 ETH" : `${n.toLocaleString("en", { maximumFractionDigits: 4 })} ETH`;
}
const day = (s) => new Date(s * 1000).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" });
const when = (s) => new Date(s * 1000).toLocaleString("en", { weekday: "long", hour: "numeric", minute: "2-digit" });
let cfg;

function coinRow(c, action) {
  return el("div", { class: "coin" },
    el("img", { src: `${cfg.avatars}/u/${c.accountId}`, alt: "", loading: "lazy", width: 52, height: 52 }),
    el("div", {}, el("b", {}, `$${c.symbol}`), el("small", {}, c.name)),
    el("div", { class: "repo" }, el("a", { href: `https://github.com/${c.repo}`, rel: "noopener", target: "_blank" }, c.repo),
      el("br"), el("small", {}, `Launched ${day(c.launchedAt)}`)),
    el("div", { class: "fees num" }, eth(c.feesWei), " ", el("br"), el("small", {}, "to collect")),
    action);
}

async function showCoins() {
  try {
    const coins = await api("/api/coins");
    $("list").replaceChildren(...(coins.length
      ? coins.map((c) => coinRow(c, el("a", { class: "button", href: `https://www.clanker.world/clanker/${c.token}`, rel: "noopener", target: "_blank", "aria-label": `Trade ${c.symbol}` }, "Trade")))
      : [el("p", { class: "quiet" }, "No coins yet. Yours could be the first.")]));
  } catch (e) {
    $("list").replaceChildren(el("p", { class: "error" }, e.message));
  }
}

function busy(button, label, job) {
  return async (ev) => {
    ev.preventDefault();
    const box = button.closest(".panel");
    box.querySelector(".error")?.remove();
    const was = button.textContent;
    button.disabled = true;
    button.textContent = label;
    try {
      await job();
      await Promise.all([showMe(), showCoins()]);
    } catch (e) {
      box.append(el("p", { class: "error", role: "alert" }, e.message));
      button.disabled = false;
      button.textContent = was;
    }
  };
}

function payoutForm(p) {
  const input = el("input", { id: "address", placeholder: "0x…", autocomplete: "off", spellcheck: "false", required: true });
  const button = el("button", { type: "submit" }, "Save address");
  const form = el("form", {},
    el("label", { for: "address" }, p.current || p.pending ? "Use a different wallet" : "Where should we send your fees?"),
    el("div", { class: "field" }, input, button),
    el("p", { class: "quiet" }, p.current
      ? "A new address starts working after 3 days. Until then, fees keep going to your current one."
      : "Use a Base wallet you control. It starts working after 1 day, which protects you if someone gets into your GitHub account."));
  form.addEventListener("submit", busy(button, "Saving…", () => api("/api/payout", { address: input.value.trim() })));
  return form;
}

async function showMe() {
  const box = $("account");
  let me;
  try {
    me = await api("/api/me");
  } catch (e) {
    return box.replaceChildren(el("p", { class: "error" }, e.message));
  }
  if (!me) {
    return box.replaceChildren(
      el("p", { class: "quiet" }, "Sign in to see what your coins have earned. We only read your public profile."),
      el("p", {}, el("br"), el("a", { class: "button", href: "/auth/login" }, "Sign in with GitHub")));
  }
  const p = me.payout;
  const out = el("button", { class: "plain", type: "button", onclick: async () => { await api("/api/logout", {}); showMe(); } }, "Sign out");
  const head = el("div", { class: "row" }, el("p", {}, "Signed in as ", el("b", {}, me.login)), out);
  if (!me.coins.length) return box.replaceChildren(head, el("p", { class: "quiet" }, "This account hasn't launched a coin yet."));
  const rows = me.coins.map((c) => {
    const b = el("button", { type: "button", disabled: !p.current || c.feesWei === "0" }, "Collect");
    b.addEventListener("click", busy(b, "Sending…", () => api("/api/collect", { repoId: c.repoId })));
    return coinRow(c, b);
  });
  box.replaceChildren(head,
    el("div", { class: "panel" }, rows),
    el("div", { class: "panel" },
      p.current && el("p", {}, "Fees go to ", el("span", { class: "mono" }, p.current)),
      p.pending && el("p", {}, el("span", { class: "mono" }, p.pending), ` starts working on ${when(p.readyAt)}.`),
      payoutForm(p)));
}

$("ticker").addEventListener("input", (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
});
$("composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!cfg || cfg.preview) return;
  const t = $("ticker").value;
  if (t.length < 2) {
    $("hint").textContent = "Pick a ticker with 2 to 10 letters or numbers.";
    return $("ticker").focus();
  }
  const text = `@${cfg.handle} launch ${t}`;
  try {
    await navigator.clipboard.writeText(text);
    $("hint").textContent = "Copied. Now post it as an issue or a comment on your repo.";
  } catch {
    $("hint").textContent = `Copy this: ${text}`;
  }
});

try {
  cfg = await api("/api/config");
  $("lead").textContent = `@${cfg.handle} launch`;
  if (cfg.preview) {
    $("notice").hidden = false;
    $("hint").textContent = "This is how a launch will work. Try a ticker.";
    $("copy").textContent = "Opens soon";
    $("copy").disabled = true;
    $("account").replaceChildren(el("p", { class: "quiet" }, "Repo owners will sign in with GitHub here to collect their fees. Sign-in opens with launches."));
    $("list").replaceChildren(el("p", { class: "quiet" }, "No coins yet. They'll appear here once launches open."));
  } else {
    await Promise.all([showCoins(), showMe()]);
  }
  if (location.hash.length > 1) document.getElementById(location.hash.slice(1))?.scrollIntoView();
} catch (e) {
  $("list").replaceChildren(el("p", { class: "error" }, e.message));
}
