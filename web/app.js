const $ = (id) => document.getElementById(id);
/** Builds elements with text nodes only: repo names and descriptions come from strangers. */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k === "hue") n.style.setProperty("--hue", v);
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
  }
  n.append(...kids.flat().filter((x) => x != null && x !== false));
  return n;
}
function svg(tag, props, ...kids) {
  const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(props)) n.setAttribute(k, v);
  n.append(...kids);
  return n;
}
async function api(path, body) {
  const r = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const v = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(v.error ?? "Something went wrong. Please try again.");
  return v;
}

// ------------------------------------------------------------------ words and numbers
const short = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const padOf = (c) => cfg.pads[c.pad];
/** An amount in the coin its network uses, ETH or SOL. */
const amount = (n, { coin }) => (n === 0 ? `0 ${coin}` : n < 0.0001 ? `<0.0001 ${coin}` : `${n.toLocaleString("en", { maximumFractionDigits: n < 1 ? 4 : 2 })} ${coin}`);
const units = (n, pad) => amount(Number(BigInt(n)) / 10 ** pad.decimals, pad);
const value = (c) => (c.market?.usd != null ? `$${short.format(c.market.usd)}` : c.cap ? amount(c.cap, padOf(c)) : "–");
function ago(ms) {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (m < 60 * 24) return `${Math.floor(m / 60)}h ago`;
  if (m < 60 * 24 * 60) return `${Math.floor(m / 1440)}d ago`;
  return new Date(ms).toLocaleDateString("en", { month: "short", year: "numeric" });
}
const month = (c) => (c.facts?.weeks ?? []).slice(-4).reduce((a, b) => a + b, 0);
const change = (c) => {
  const p = c.market?.change24h;
  return p == null ? null : { text: `${p > 0 ? "+" : ""}${p.toFixed(1)}%`, tone: p > 0 ? "up" : p < 0 ? "down" : "" };
};
const repoOf = (c) => c.facts?.fullName ?? c.repo;

// ------------------------------------------------------------------ pictures
const HUES = {
  TypeScript: "#5b9cf0", JavaScript: "#f2dc5d", Python: "#5fa8d8", Rust: "#f09a6b", Go: "#4fd0e6", Java: "#d9913b", "C++": "#f5719c",
  C: "#9aa5b8", "C#": "#5cc15a", Ruby: "#e8564f", PHP: "#8f98dc", Swift: "#ff7d5c", Kotlin: "#b48cff", Solidity: "#b9b4d6", Lua: "#7f8dff",
  HTML: "#f0744f", CSS: "#a27be0", Shell: "#9be564", Zig: "#f5b041", Dart: "#3cc8c0", Vue: "#5fcf9a", Svelte: "#ff6b45", Elixir: "#a985c4", Haskell: "#a596cc",
};
const hue = (c) => HUES[c.facts?.language] ?? "#a9a6b6";

/** The repo's year as a skyline. Heights use a square root, so quiet weeks still show next to busy ones. */
function ridge(c) {
  const w = c.facts?.weeks;
  if (c.facts?.gone) return el("p", { class: "none" }, "This repo is no longer public.");
  if (!w?.length) return el("p", { class: "none" }, "Counting commits…");
  if (!w.some(Boolean)) return el("p", { class: "none" }, `No commits in the last year.${c.facts.pushedAt ? ` Last push ${ago(Date.parse(c.facts.pushedAt))}.` : ""}`);
  const W = 1000, H = 100, top = Math.sqrt(Math.max(12, ...w));
  const pts = w.map((v, i) => [(i / (w.length - 1)) * W, H - 2 - (Math.sqrt(v) / top) * (H - 8)]);
  let line = `M${pts[0][0]} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], mid = ((x0 + x1) / 2).toFixed(1);
    line += `C${mid} ${y0.toFixed(1)} ${mid} ${y1.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }
  const area = `${line}V${H}H0Z`;
  const total = w.reduce((a, b) => a + b, 0);
  return svg("svg", { class: "ridge", viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", role: "img", "aria-label": `${total} commits in the last year, ${month(c)} in the last four weeks` },
    svg("path", { class: "back", d: area }), svg("path", { class: "fill", d: area }), svg("path", { class: "edge", d: line }));
}
/** The coin's logo or the owner's GitHub picture, or a drawn mark when there isn't one. */
function face(c) {
  const mark = () => {
    let h = 2166136261;
    for (const ch of repoOf(c)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    const g = svg("svg", { class: "face", viewBox: "-1 -1 7 7", "aria-hidden": "true" });
    for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) {
      if (!((h >>> (y * 3 + x)) & 1)) continue;
      for (const at of x === 2 ? [2] : [x, 4 - x]) g.append(svg("rect", { x: at, y, width: 1.03, height: 1.03, fill: hue(c) }));
    }
    return g;
  };
  if (cfg.preview) return mark();
  const img = el("img", { class: "face", src: c.logo ? `/logo/${c.repoId}` : `${cfg.avatars}/u/${c.accountId}?s=160`, alt: "", loading: "lazy", width: 48, height: 48 });
  img.addEventListener("error", () => img.replaceWith(mark()), { once: true });
  return img;
}

// ------------------------------------------------------------------ feed
let cfg, coins = null, shown = 50, sort = "new", seen = null, drawn = "";
const orders = {
  new: (a, b) => b.launchedAt - a.launchedAt,
  cap: (a, b) => (b.market?.usd ?? -1) - (a.market?.usd ?? -1) || b.cap - a.cap,
  active: (a, b) => month(b) - month(a),
};
const tradeLink = (c, label = "Trade") => cfg.preview
  ? el("span", { class: "button go", "aria-disabled": "true" }, label)
  : el("a", { class: "button go", href: padOf(c).trade + c.token, target: "_blank", rel: "noopener", "aria-label": `Trade ${c.symbol} on ${padOf(c).tradeOn ?? padOf(c).name}` }, label);

function feedRow(c) {
  const d = change(c);
  const fresh = seen && !seen.has(c.token);
  return el("li", { class: fresh ? "coin fresh" : "coin", hue: hue(c) },
    el("div", { class: "who" }, face(c), el("div", {},
      el("a", { class: "sym", href: `#/coin/${c.repoId}/${c.pad}` }, `$${c.symbol}`),
      el("span", { class: "sub" }, repoOf(c)),
      el("span", { class: "sub" }, c.facts?.language && [el("i", { class: "dot" }), `${c.facts.language}, `], cfg.preview ? `example on ${padOf(c).name}` : `${ago(c.launchedAt * 1000)} on ${padOf(c).name}`))),
    ridge(c),
    el("div", { class: "num" }, value(c), el("small", {}, c.market?.volume24h != null ? `$${short.format(c.market.volume24h)} traded` : "")),
    el("div", { class: `num day ${d?.tone ?? ""}` }, d?.text ?? "–"),
    tradeLink(c));
}
function drawFeed() {
  if (!coins) return;
  const q = $("search").value.trim().toLowerCase().replace(/^\$/, "");
  const list = coins.filter((c) => !c.hidden).filter((c) => !q || [c.symbol, c.name, repoOf(c), c.token, padOf(c).name].some((x) => x.toLowerCase().includes(q))).sort(orders[sort]);
  $("feed").replaceChildren(...(list.length ? list.slice(0, shown).map(feedRow)
    : [q ? el("li", { class: "empty" }, `Nothing matches "${q}".`)
      : el("li", { class: "empty" }, el("p", {}, "No coins yet. The first repo owner to launch will be at the top of this page."), el("a", { class: "button", href: "#/launch" }, "Launch a coin"))]));
  $("more").hidden = list.length <= shown;
  seen = new Set(coins.map((c) => c.token));
}
async function loadCoins() {
  try {
    const next = await api("/api/coins");
    const same = JSON.stringify(next);
    coins = next;
    if (same === drawn) return;
    drawn = same;
    if (view === "feed") drawFeed();
    if (view === "coin") drawCoin();
  } catch (e) {
    if (!coins) $("feed").replaceChildren(el("li", { class: "empty error" }, e.message));
  }
}

// ------------------------------------------------------------------ one coin
const details = new Map();
let current = null;
/** Prices, commits and releases of the coin on screen. */
async function loadDetail(c) {
  const k = `${c.repoId}/${c.pad}`, had = details.get(k);
  if (cfg.preview || (had && Date.now() - had.at < 60_000)) return;
  details.set(k, { ...had, at: Date.now() });
  try {
    const got = await api(`/api/coin/${k}`), same = JSON.stringify(got) === had?.text;
    details.set(k, { ...got, text: JSON.stringify(got), at: Date.now() });
    if (!same && view === "coin") drawCoin();
  } catch { /* the page works without them; it asks again in a minute */ }
}
const day = (ms, near) => new Date(ms).toLocaleString("en", near ? { month: "short", day: "numeric", hour: "numeric" } : { month: "short", day: "numeric" });
const place = (n, x) => { n.style.setProperty("--x", `${(x * 100).toFixed(2)}%`); return n; };
/** The coin's value over time, with the repo's releases and commits on the same clock. */
function chart(c, d) {
  const m = c.market, pts = d?.history ?? [];
  if (!(m?.usd && m?.price) || pts.length < 3) return null;
  const now = Date.now() / 1000, from = pts[0][0], span = Math.max(now - from, 1), scale = m.usd / m.price;
  const all = [...pts.map(([t, p]) => [t, p * scale]), [now, m.usd]].filter(([t]) => t <= now);
  const vs = all.map((p) => p[1]), hi = Math.max(...vs), lo = Math.min(...vs), room = (hi - lo) * 0.08 || hi * 0.05;
  const X = (t) => (t - from) / span, Y = (v) => 100 - ((v - lo + room) / (hi - lo + 2 * room)) * 100;
  // a price holds until the next trade, so the line moves in steps
  let line = `M0 ${Y(all[0][1]).toFixed(2)}`;
  for (const [t, v] of all.slice(1)) line += `H${(X(t) * 1000).toFixed(1)}V${Y(v).toFixed(2)}`;
  const inside = (x) => { const t = Date.parse(x.at) / 1000; return t >= from && t <= now ? X(t) : null; };
  const releases = (d.releases ?? []).filter((r) => inside(r) !== null), commits = (d.commits ?? []).filter((x) => inside(x) !== null);
  const near = span < 5 * 86_400;
  return el("figure", { class: "chart", hue: hue(c) },
    el("figcaption", {}, el("b", {}, "Market value"), commits.length || releases.length ? " with the repo's commits and releases" : " since launch"),
    el("div", { class: "plot" },
      svg("svg", { viewBox: "0 0 1000 100", preserveAspectRatio: "none", role: "img", "aria-label": `Market value from $${short.format(all[0][1])} to $${short.format(m.usd)}, lowest $${short.format(lo)}, highest $${short.format(hi)}` },
        svg("path", { class: "fill", d: `${line}V100H0Z` }), svg("path", { class: "edge", d: line })),
      el("span", { class: "hi" }, `$${short.format(hi)}`), el("span", { class: "lo" }, `$${short.format(lo)}`),
      releases.map((r) => place(el("span", { class: inside(r) > 0.7 ? "tag left" : "tag", title: r.name }, el("b", {}, r.name)), inside(r)))),
    el("div", { class: "ticks" }, commits.map((x) => place(el("i", { title: `${x.title} (${day(Date.parse(x.at), true)})` }), inside(x)))),
    el("div", { class: "scale" }, el("span", {}, day(from * 1000, near)), commits.length > 0 && el("span", {}, "Each mark is a commit"), el("span", {}, "Now")));
}
const outside = (href, ...kids) => (/^https:\/\/github\.com\//.test(href) ? el("a", { href, target: "_blank", rel: "noopener" }, ...kids) : el("span", {}, ...kids));
const listing = (title, rows, none) => el("section", { class: "listing" }, el("h2", {}, title), rows.length ? el("ul", {}, rows) : el("p", { class: "soft" }, none));
function repoNews(c, d) {
  if (!d?.commits || c.facts?.gone) return null;
  const row = (href, what, sub) => el("li", {}, outside(href, what), el("small", {}, sub));
  return el("div", { class: "pair" },
    listing("Latest commits", d.commits.slice(0, 5).map((x) => row(x.url, x.title, [x.by, ago(Date.parse(x.at))].filter(Boolean).join(", "))), "No commits found yet."),
    listing("Releases", d.releases.slice(0, 5).map((r) => row(r.url, r.name, ago(Date.parse(r.at)))), "This repo hasn't published a release."));
}
function people(c) {
  if (!c.split?.length && !c.bounties?.length) return null;
  const left = 100 - (c.split ?? []).reduce((n, p) => n + p.percent, 0);
  return el("div", { class: "pair" },
    c.split?.length > 0 && listing("Who gets the owner's fees", [
      ...c.split.map((p) => el("li", {}, outside(`https://github.com/${p.login}`, p.login), el("small", {}, `${p.percent}%`))),
      el("li", {}, "The repo's owner", el("small", {}, `${left}%`))]),
    c.bounties?.length > 0 && listing("Open bounties", c.bounties.map((b) => el("li", {}, outside(`https://github.com/${repoOf(c)}/issues/${b.issue}`, `Issue #${b.issue}`), el("small", {}, units(b.amount, padOf(c)))))));
}
function copier(label, text) {
  const b = el("button", { type: "button", class: "quiet-button" }, label);
  b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; } catch { b.textContent = "Couldn't copy"; }
    setTimeout(() => { b.textContent = label; }, 2_000);
  });
  return b;
}
function drawCoin() {
  const [, , id, pad] = location.hash.split("/"), these = coins?.filter((x) => x.repoId === id) ?? [];
  const c = these.find((x) => x.pad === pad) ?? these[0];
  const back = el("a", { class: "back-link", href: "#/" }, "Back to all coins");
  if (!c) return $("coin").replaceChildren(back, el("p", { class: "empty" }, coins ? "There's no coin for this repo." : "Loading…"));
  const d = change(c), f = c.facts;
  const fact = (k, v, tone = "") => v != null && el("div", {}, el("dt", {}, k), el("dd", { class: tone }, v));
  current = c;
  loadDetail(c);
  const more = details.get(`${c.repoId}/${c.pad}`);
  $("coin").replaceChildren(...[back, el("div", { class: "big", hue: hue(c) },
    el("div", { class: "title" }, face(c), el("h1", {}, `$${c.symbol}`)),
    el("p", { class: "about" }, c.own?.description || f?.description || `The coin of ${repoOf(c)}.`),
    ridge(c), f?.weeks?.some(Boolean) && el("div", { class: "scale" }, el("span", {}, "A year ago"), el("span", {}, "Commits a week"), el("span", {}, "Now"))),
    el("dl", { class: "facts" },
      fact("Value", value(c)), fact("Launched on", padOf(c).name), d && fact("24 hours", d.text, d.tone),
      c.market?.volume24h != null && fact("Traded in 24 hours", `$${short.format(c.market.volume24h)}`),
      f?.weeks && fact("Commits in 4 weeks", String(month(c))), f?.pushedAt && fact("Last push", ago(Date.parse(f.pushedAt))),
      f?.stars != null && fact("Stars", short.format(f.stars)), !cfg.preview && fact(c.uncollected && c.uncollected !== c.fees ? "Uncollected fees" : "Owner's uncollected fees", units(c.uncollected ?? c.fees, padOf(c))),
      more?.earned && fact("Fees earned so far", units(more.earned, padOf(c)))),
    el("div", { class: "actions" }, tradeLink(c, cfg.preview ? "Trading opens soon" : `Trade on ${padOf(c).tradeOn ?? padOf(c).name}`),
      !cfg.preview && !f?.gone && el("a", { class: "button quiet-button", href: `https://github.com/${repoOf(c)}`, target: "_blank", rel: "noopener" }, "See the repo"),
      ...[["website", "Website"], ["x", "X"], ["telegram", "Telegram"]].map(([k, label]) => /^https:\/\//.test(c.own?.[k] ?? "") && el("a", { class: "button quiet-button", href: c.own[k], target: "_blank", rel: "noopener noreferrer nofollow ugc" }, label)),
      !cfg.preview && copier("Copy address", c.token),
      !cfg.preview && copier("Copy README badge", `[![$${c.symbol} on ClankRepo](${location.origin}/badge/${c.repoId}/${c.pad}.svg)](${location.origin}/#/coin/${c.repoId}/${c.pad})`),
      !cfg.preview && el("a", { class: "address", href: `${padOf(c).explorer}/token/${c.token}`, target: "_blank", rel: "noopener" }, c.token),
      cfg.preview && el("p", { class: "soft" }, "This is a made-up example, not a real repo or coin.")),
    chart(c, more), people(c), repoNews(c, more)].filter(Boolean));
}

// ------------------------------------------------------------------ collecting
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
      await Promise.all([showMe(), loadCoins()]);
    } catch (e) {
      box.append(el("p", { class: "error", role: "alert" }, e.message));
      button.disabled = false;
      button.textContent = was;
    }
  };
}
function payoutForm(p, pad) {
  const { network, instant } = cfg.pads[pad], solana = cfg.pads[pad].coin === "SOL", id = `address-${pad}`;
  const input = el("input", { id, placeholder: solana ? "Solana address" : "0x…", autocomplete: "off", spellcheck: "false", required: true });
  const button = el("button", { type: "submit" }, "Save address");
  const form = el("form", {},
    el("label", { for: id }, p.current || p.pending ? "Use a different wallet" : `Where should we send your ${network} fees?`),
    el("div", { class: "field" }, input, button),
    el("p", { class: "soft" }, p.current
      ? "A new address starts working after 3 days. Until then, fees keep going to your current one."
      : solana ? "Use a Solana wallet you control, not an exchange deposit address. When you collect, the SOL arrives within a minute or so. Changing this wallet later takes 3 days."
      : instant ? `Use a wallet you control on ${network}. It works at once. Changing it later takes 3 days.`
      : `Use a wallet you control on ${network}. It starts working after 1 day, which protects you if someone gets into your GitHub account.`));
  form.addEventListener("submit", busy(button, "Saving…", () => api("/api/payout", { pad, address: input.value.trim() })));
  return form;
}
async function showMe() {
  const box = $("account");
  if (cfg.preview) return box.replaceChildren(el("p", { class: "lead" }, "Repo owners will sign in with GitHub here to collect what their coins have earned. Sign-in opens with launches."));
  let me;
  try {
    me = await api("/api/me");
  } catch (e) {
    return box.replaceChildren(el("p", { class: "error" }, e.message));
  }
  if (!me) {
    return box.replaceChildren(el("p", { class: "lead" }, "Sign in to see what your coins have earned. We only read your public profile."),
      el("a", { class: "button", href: "/auth/login" }, "Sign in with GitHub"));
  }
  const out = el("button", { class: "quiet-button", type: "button", onclick: async () => { await api("/api/logout", {}); showMe(); } }, "Sign out");
  const head = el("div", { class: "row" }, el("p", {}, "Signed in as ", el("b", {}, me.login)), out);
  const mine = me.pads.filter((x) => x.coins.length || x.down);
  if (!mine.length) return box.replaceChildren(head, el("p", { class: "lead" }, "This account hasn't launched a coin, and nobody has shared fees with it yet."), el("a", { class: "button", href: "#/launch" }, "Launch a coin"));
  // each network has its own fees and its own wallet address
  box.replaceChildren(head, ...mine.flatMap((x) => [
    me.pads.length > 1 && el("h2", {}, `${cfg.pads[x.pad].name}, on ${cfg.pads[x.pad].network}`),
    ...(x.down ? [el("p", { class: "error" }, `We can't reach ${cfg.pads[x.pad].network} right now. Your fees are safe. Please try again in a few minutes.`)] : collectPanels(x, String(me.id))),
  ]).filter(Boolean));
}
function collectPanels({ pad, payout: p, coins: list }, me) {
  const at = cfg.pads[pad];
  const date = (s) => new Date(s * 1000).toLocaleString("en", { weekday: "long", hour: "numeric", minute: "2-digit" });
  const rows = list.map((c) => {
    const b = el("button", { type: "button", disabled: !p.current || !!c.waiting || BigInt(c.fees) < BigInt(at.min ?? 1) }, "Collect");
    b.addEventListener("click", busy(b, at.coin === "SOL" ? "Starting…" : "Sending…", () => api("/api/collect", { pad, repoId: c.repoId })));
    return el("div", { class: "mine" }, el("div", { class: "who" }, face(c), el("div", {}, el("a", { class: "sym", href: `#/coin/${c.repoId}/${c.pad}` }, `$${c.symbol}`), el("span", { class: "sub" }, c.repo), c.own === false && el("span", { class: "sub" }, "Shared with you"))),
      el("div", { class: "num" }, units(c.fees, at), el("small", {}, "to collect")), b,
      c.waiting?.who === me && el("p", { class: "soft way" }, `${units(c.waiting.amount, at)} is on its way to ${c.waiting.to.slice(0, 4)}…${c.waiting.to.slice(-4)}. It arrives ${c.waiting.readyAt * 1000 > Date.now() ? `after ${date(c.waiting.readyAt)}` : "in a few minutes"}.`));
  });
  return [
    el("div", { class: "panel" }, rows, pad === "pons" && el("p", { class: "soft" }, "Pons pays fees out in batches, so new trades can take a while to show up here."),
      pad === "stonkfun" && el("p", { class: "soft" }, `StonkFun pays fees out on its own schedule, so new trades can take a while to show up here. You can collect from ${units(at.min, at)}.`),
      (pad === "pumpfun" || pad === "clankrepo") && el("p", { class: "soft" }, `You can collect from ${units(at.min, at)}.`)),
    el("div", { class: "panel" },
      p.current && el("p", {}, "Fees go to ", el("span", { class: "mono" }, p.current)),
      p.pending && el("p", {}, el("span", { class: "mono" }, p.pending), ` starts working on ${date(p.readyAt)}.`),
      payoutForm(p, pad)),
  ];
}

// ------------------------------------------------------------------ launch box
$("ticker").addEventListener("input", (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""); });
const picked = () => document.querySelector("[name=pad]:checked").value;
function drawPad() {
  $("tail").hidden = picked() === "clanker";
  $("tail").textContent = `on ${picked()}`;
  for (const x of document.querySelectorAll("[data-pad]")) x.hidden = x.dataset.pad !== picked();
}
$("where").addEventListener("change", drawPad);
$("composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!cfg || cfg.preview) return;
  const t = $("ticker").value;
  if (t.length < 2) { $("hint").textContent = "Pick a ticker with 2 to 10 letters or numbers."; return $("ticker").focus(); }
  const extra = ["description", "website", "x", "telegram"].map((k) => [k, $(`add-${k}`).value.replace(/\s+/g, " ").trim()]).filter(([, v]) => v).map(([k, v]) => `\n${k}: ${v}`).join("");
  const text = `@${cfg.handle} launch ${t}${picked() === "clanker" ? "" : ` on ${picked()}`}${extra}`;
  try {
    await navigator.clipboard.writeText(text);
    $("hint").textContent = "Copied. Now post it as an issue or a comment on your repo.";
  } catch { $("hint").textContent = `Copy this: ${text}`; }
});

// ------------------------------------------------------------------ pages
let view = "";
function route(first) {
  const name = location.hash.split("/")[1] || "feed";
  view = ["feed", "coin", "launch", "collect"].includes(name) ? name : "feed";
  for (const s of document.querySelectorAll("[data-view]")) s.hidden = s.dataset.view !== view;
  for (const a of document.querySelectorAll("[data-nav]")) {
    if (a.dataset.nav === view) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  if (view === "feed") drawFeed();
  if (view === "coin") drawCoin();
  if (view === "collect") showMe();
  if (first !== true) { scrollTo(0, 0); $("main").focus({ preventScroll: true }); }
}
for (const b of document.querySelectorAll("[data-sort]")) b.addEventListener("click", () => {
  sort = b.dataset.sort; shown = 50;
  for (const x of document.querySelectorAll("[data-sort]")) x.setAttribute("aria-pressed", String(x === b));
  drawFeed();
});
$("search").addEventListener("input", () => { shown = 50; drawFeed(); });
$("more").addEventListener("click", () => { shown += 50; drawFeed(); });

try {
  cfg = await api("/api/config");
  $("lead").textContent = `@${cfg.handle} launch`;
  for (const x of document.querySelectorAll("[name=pad]")) x.closest("label").hidden = !cfg.pads[x.value];
  if (!cfg.pads[picked()]) document.querySelector("[name=pad]").checked = true;
  $("where").hidden = Object.keys(cfg.pads).length < 2;
  drawPad(); // the browser may have kept an earlier choice
  if (cfg.preview) {
    $("notice").hidden = false;
    $("copy").textContent = "Opens soon";
    $("copy").disabled = true;
    $("hint").textContent = "Launches aren't open yet, so the bot won't reply to comments.";
  }
  addEventListener("hashchange", route);
  route(true);
  await loadCoins();
  if (!cfg.preview) setInterval(() => { if (!document.hidden) { loadCoins(); if (view === "coin" && current) loadDetail(current); } }, 20_000);
} catch (e) {
  document.querySelector('[data-view="feed"]').hidden = false;
  $("feed").replaceChildren(el("li", { class: "empty error" }, e.message));
}
