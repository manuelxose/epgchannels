/**
 * <epg-grid> — framework-agnostic programme grid (channels × time).
 *
 *   <script type="module" src="https://HOST/widget/v1/epg-grid.js"></script>
 *   <epg-grid src="https://HOST/widget/v1/grid" country="ES" hours="6"></epg-grid>
 *
 * Works in plain HTML, Angular, React, Vue… It only needs an endpoint that
 * returns the Widget Grid contract v1 (widget/README.md) or data set directly
 * through the `data` property. No dependencies, no build step.
 *
 * Attributes: src, country, channels (csv), category, hours (1-24), limit
 * (1-100), refresh (seconds, ≥60, 0 = off), theme (light|dark|auto),
 * channel-href (template with {id}), time-zone (IANA), lang.
 * Event: `programme-select` → detail { channel, programme }. Clicking a programme opens its detail
 * panel inside the widget; call preventDefault() on the event to handle the click yourself instead.
 * Theming: --epg-bg --epg-surface --epg-fg --epg-muted --epg-line --epg-accent --epg-live --epg-font.
 */
const CSS = `
:host{--epg-bg:#fff;--epg-surface:#f5f6f8;--epg-fg:#15181e;--epg-muted:#5d6573;--epg-line:#e2e5ea;
--epg-accent:#4f46e5;--epg-live:#e11d48;--epg-font:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
--ppm:4px;--ch:150px;--row:56px;display:block;font:14px/1.3 var(--epg-font);color:var(--epg-fg)}
:host([theme=dark]){color-scheme:dark;--epg-bg:#0f1218;--epg-surface:#171b24;--epg-fg:#eef0f4;--epg-muted:#9aa3b2;--epg-line:#262c38;--epg-accent:#818cf8;--epg-live:#fb7185}
@media (prefers-color-scheme:dark){:host([theme=auto]){--epg-bg:#0f1218;--epg-surface:#171b24;--epg-fg:#eef0f4;--epg-muted:#9aa3b2;--epg-line:#262c38;--epg-accent:#818cf8;--epg-live:#fb7185}}
@media (max-width:640px){:host{--ppm:3px;--ch:104px}}
.box{background:var(--epg-bg);border:1px solid var(--epg-line);border-radius:12px;overflow:auto;max-height:var(--epg-height,70vh);position:relative;scroll-behavior:smooth}
.canvas{position:relative;width:calc(var(--ch) + var(--span) * var(--ppm))}
.head{display:flex;position:sticky;top:0;z-index:3;background:var(--epg-bg);border-bottom:1px solid var(--epg-line)}
.corner{position:sticky;left:0;z-index:4;width:var(--ch);flex:none;padding:10px 12px;background:var(--epg-bg);font-weight:600;color:var(--epg-muted);border-right:1px solid var(--epg-line)}
.times{position:relative;flex:1;height:38px}
.times span{position:absolute;left:calc(var(--s) * var(--ppm));top:11px;padding-left:6px;color:var(--epg-muted);font-variant-numeric:tabular-nums;border-left:1px solid var(--epg-line);height:27px}
.tag{position:absolute;left:calc(var(--s) * var(--ppm));top:8px;transform:translateX(-50%);background:var(--epg-live);color:#fff;font:600 11px var(--epg-font);padding:2px 6px;border-radius:99px;z-index:1}
.row{display:flex;height:var(--row);border-bottom:1px solid var(--epg-line);content-visibility:auto;contain-intrinsic-size:auto var(--row)}
.ch{position:sticky;left:0;z-index:2;width:var(--ch);flex:none;display:flex;align-items:center;gap:8px;padding:0 10px;background:var(--epg-surface);border-right:1px solid var(--epg-line);overflow:hidden}
.ch a,.ch span{color:inherit;text-decoration:none;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ch a:hover{text-decoration:underline}
.ch img{width:28px;height:28px;object-fit:contain;flex:none;border-radius:4px}
.track{position:relative;flex:1}
.prog{all:unset;box-sizing:border-box;position:absolute;top:4px;bottom:4px;left:calc(var(--s) * var(--ppm) + 1px);width:calc(var(--w) * var(--ppm) - 2px);
padding:6px 8px;border-radius:8px;background:var(--epg-surface);border:1px solid var(--epg-line);overflow:hidden;cursor:pointer;display:flex;flex-direction:column;justify-content:center}
.prog b{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.prog small{color:var(--epg-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
.prog:hover{border-color:var(--epg-accent)}
.prog:focus-visible{outline:2px solid var(--epg-accent);outline-offset:1px}
.prog.live{border-color:var(--epg-live);box-shadow:inset 3px 0 0 var(--epg-live)}
.prog.past{opacity:.55}
.now{position:absolute;top:0;bottom:0;left:calc(var(--ch) + var(--s) * var(--ppm));width:2px;background:var(--epg-live);z-index:1;pointer-events:none}
.msg{padding:24px;text-align:center;color:var(--epg-muted)}
.foot{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:8px 2px;color:var(--epg-muted);font-size:12px}
.more{all:unset;cursor:pointer;padding:6px 12px;border-radius:99px;border:1px solid var(--epg-line);color:var(--epg-fg);font-weight:600}
.more:hover{border-color:var(--epg-accent)}
.detail{box-sizing:border-box;width:min(28rem,calc(100% - 24px));max-height:calc(100% - 24px);padding:0;border:1px solid var(--epg-line);border-radius:12px;background:var(--epg-bg);color:var(--epg-fg);font:14px/1.45 var(--epg-font);overflow:auto}
.detail::backdrop{background:rgba(0,0,0,.55)}
.detail img{display:block;width:100%;aspect-ratio:16/9;max-height:min(38vh,240px);object-fit:cover;background:var(--epg-surface)}
.detail-body{display:grid;gap:8px;padding:16px 18px 18px}
.detail-ch{margin:0;color:var(--epg-muted);font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
.detail h2{margin:0;font-size:18px;line-height:1.25}
.detail-when{margin:0;color:var(--epg-muted);font-variant-numeric:tabular-nums}
.detail-live{display:inline-block;margin-right:6px;padding:1px 7px;border-radius:99px;background:var(--epg-live);color:#fff;font-size:11px;font-weight:700}
.detail-desc{margin:0}
.detail-link{justify-self:start;margin-top:4px;color:var(--epg-fg);font-weight:600}
.detail-close{all:unset;position:absolute;top:8px;right:8px;width:36px;height:36px;display:grid;place-items:center;border-radius:99px;background:var(--epg-bg);border:1px solid var(--epg-line);cursor:pointer;font-size:18px;line-height:1}
.detail-close:focus-visible,.detail-link:focus-visible{outline:2px solid var(--epg-accent);outline-offset:2px}
@media (prefers-reduced-motion:reduce){.box{scroll-behavior:auto}}
`;

const MIN = 60_000;
const QUERY_ATTRS = ['country', 'channels', 'category', 'hours', 'limit', 'from'];
/** Resolves a (possibly relative) URL from the data against `base`; only http(s) survives. */
const safeUrl = (value, base) => {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value, base);
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};

class EpgGrid extends HTMLElement {
  static observedAttributes = ['src', ...QUERY_ATTRS, 'refresh', 'channel-href', 'time-zone', 'lang'];

  #data = null;
  #page = 1;
  #timers = [];
  #anchored = false;
  #abort = null;

  constructor() {
    super();
    // The dialog lives outside [part=root] so a refresh re-render does not close it.
    this.attachShadow({ mode: 'open' }).innerHTML =
      `<style>${CSS}</style><div part="root"></div><dialog class="detail" part="detail" aria-labelledby="epg-detail-title"></dialog>`;
    const dialog = this.shadowRoot.querySelector('dialog');
    // A click on the backdrop lands on the <dialog> itself.
    dialog.addEventListener('click', (event) => event.target === dialog && dialog.close());
  }

  /** Data in the Widget Grid v1 shape; setting it renders without fetching. */
  get data() {
    return this.#data;
  }
  set data(value) {
    this.#data = value;
    this.#anchored = false;
    this.#render();
  }

  connectedCallback() {
    if (!this.hasAttribute('theme')) this.setAttribute('theme', 'auto');
    this.#timers.push(setInterval(() => this.#tick(), 30_000));
    this.#schedule();
    if (this.getAttribute('src')) this.#load();
    else this.#render();
  }

  disconnectedCallback() {
    this.#timers.forEach(clearInterval);
    this.#timers = [];
    this.#abort?.abort();
  }

  attributeChangedCallback(name, previous, next) {
    if (!this.isConnected || previous === next) return;
    if (name === 'refresh') return this.#schedule();
    if (name === 'src' || QUERY_ATTRS.includes(name)) {
      this.#page = 1;
      this.#anchored = false;
      return this.#load();
    }
    this.#render();
  }

  /** Re-fetches the current pages; called by the auto-refresh timer too. */
  async refresh() {
    await this.#load(false);
  }

  #schedule() {
    clearInterval(this.#timers[1]);
    const seconds = Number(this.getAttribute('refresh') ?? 300);
    if (seconds > 0) this.#timers[1] = setInterval(() => this.refresh(), Math.max(60, seconds) * 1000);
  }

  #url(page) {
    const url = new URL(this.getAttribute('src'), document.baseURI);
    for (const name of QUERY_ATTRS) {
      const value = this.getAttribute(name);
      if (value) url.searchParams.set(name, value);
    }
    url.searchParams.set('page', String(page));
    return url;
  }

  async #fetchPage(page, signal) {
    const response = await fetch(this.#url(page), { signal, headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    if (body?.version !== 1 || !Array.isArray(body.channels)) throw new Error('respuesta fuera del contrato v1');
    return body;
  }

  async #load(reset = true) {
    if (!this.getAttribute('src')) return;
    this.#abort?.abort();
    const controller = (this.#abort = new AbortController());
    if (reset && !this.#data) this.#message('Cargando programación…');
    try {
      const pages = reset ? 1 : this.#page;
      let merged = null;
      for (let page = 1; page <= pages; page += 1) {
        const body = await this.#fetchPage(page, controller.signal);
        merged = merged ? { ...body, channels: [...merged.channels, ...body.channels] } : body;
      }
      this.#page = pages;
      this.#data = merged;
      this.#render();
    } catch (error) {
      if (error.name === 'AbortError') return;
      if (!this.#data) this.#message('No se pudo cargar la programación.');
      this.dispatchEvent(new CustomEvent('epg-error', { detail: error, bubbles: true, composed: true }));
    }
  }

  async #more() {
    const controller = (this.#abort = new AbortController());
    try {
      const body = await this.#fetchPage(this.#page + 1, controller.signal);
      this.#page += 1;
      this.#data = { ...body, channels: [...this.#data.channels, ...body.channels] };
      this.#render();
    } catch (error) {
      if (error.name !== 'AbortError') this.dispatchEvent(new CustomEvent('epg-error', { detail: error, bubbles: true, composed: true }));
    }
  }

  #root() {
    return this.shadowRoot.querySelector('[part=root]');
  }

  #message(text) {
    const p = document.createElement('p');
    p.className = 'msg';
    p.textContent = text;
    this.#root().replaceChildren(p);
  }

  #formatter() {
    const timeZone = this.getAttribute('time-zone') || undefined;
    return new Intl.DateTimeFormat(this.getAttribute('lang') || document.documentElement.lang || 'es', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone,
    });
  }

  #render() {
    const data = this.#data;
    if (!data) return;
    if (!data.channels.length) return this.#message('No hay programación para esta selección.');

    const start = Date.parse(data.window.start);
    const end = Date.parse(data.window.end);
    const span = (end - start) / MIN;
    const fmt = this.#formatter();
    const href = this.getAttribute('channel-href');
    // Relative URLs in the data belong to the server that sent it.
    const base = this.getAttribute('src') ? new URL(this.getAttribute('src'), document.baseURI).href : document.baseURI;
    let focusable = false; // roving tabindex: the first rendered programme is the entry point
    const now = Date.now();
    const el = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };

    const box = el('div', 'box');
    box.setAttribute('role', 'grid');
    box.setAttribute('aria-label', 'Parrilla de canales y horarios');
    box.setAttribute('aria-rowcount', String(data.channels.length + 1));
    const canvas = el('div', 'canvas');
    canvas.style.setProperty('--span', String(span));

    const head = el('div', 'head');
    head.setAttribute('role', 'row');
    const corner = el('div', 'corner', 'Canal');
    corner.setAttribute('role', 'columnheader');
    const times = el('div', 'times');
    times.setAttribute('role', 'columnheader');
    times.setAttribute('aria-label', 'Horario');
    for (let at = 0; at < span; at += 30) {
      const tick = el('span', '', fmt.format(start + at * MIN));
      tick.style.setProperty('--s', String(at));
      times.append(tick);
    }
    head.append(corner, times);
    canvas.append(head);

    data.channels.forEach((channel, rowIndex) => {
      const row = el('div', 'row');
      row.setAttribute('role', 'row');
      const header = el('div', 'ch');
      header.setAttribute('role', 'rowheader');
      const logo = safeUrl(channel.logo, base);
      if (logo) {
        const img = el('img');
        Object.assign(img, { src: logo, alt: '', loading: 'lazy', decoding: 'async', width: 28, height: 28 });
        img.onerror = () => img.remove();
        header.append(img);
      }
      // The channel's own `url` (from the data) wins over the `channel-href` template.
      const channelUrl = safeUrl(channel.url, base) ?? (href ? href.replace('{id}', encodeURIComponent(channel.id)) : null);
      if (channelUrl) {
        const link = el('a', '', channel.name);
        link.href = channelUrl;
        link.setAttribute('aria-label', `Programación de ${channel.name}`);
        header.append(link);
      } else header.append(el('span', '', channel.name));

      const track = el('div', 'track');
      channel.programmes.forEach((programme, colIndex) => {
        const s = Date.parse(programme.start);
        const e = Date.parse(programme.end);
        const from = Math.max(s, start);
        const to = Math.min(e, end);
        if (!(to > from)) return;
        // A button: it opens the detail panel in place; the programme's own page is linked from there.
        const cell = el('button', 'prog');
        cell.type = 'button';
        cell.setAttribute('role', 'gridcell');
        cell.setAttribute('aria-haspopup', 'dialog');
        cell.dataset.cell = `${rowIndex}-${colIndex}`;
        cell.dataset.start = String(s);
        cell.dataset.end = String(e);
        cell.tabIndex = focusable ? -1 : 0;
        focusable = true;
        cell.style.setProperty('--s', String((from - start) / MIN));
        cell.style.setProperty('--w', String((to - from) / MIN));
        const label = `${fmt.format(s)} – ${fmt.format(e)}`;
        cell.setAttribute('aria-label', `${channel.name}: ${programme.title}, ${label}`);
        cell.append(el('b', '', programme.title), el('small', '', programme.genre ? `${label} · ${programme.genre}` : label));
        cell.classList.toggle('live', s <= now && now < e);
        cell.classList.toggle('past', e <= now);
        cell.addEventListener('click', () => {
          const select = new CustomEvent('programme-select', { detail: { channel, programme }, bubbles: true, composed: true, cancelable: true });
          if (this.dispatchEvent(select)) this.#detail(channel, programme, base);
        });
        cell.addEventListener('keydown', (event) => this.#key(event));
        track.append(cell);
      });
      row.append(header, track);
      canvas.append(row);
    });

    const nowLine = el('span', 'now');
    nowLine.setAttribute('aria-hidden', 'true');
    const nowTag = el('b', 'tag');
    nowTag.setAttribute('aria-hidden', 'true');
    times.append(nowTag);
    canvas.append(nowLine);
    box.append(canvas);

    const foot = el('div', 'foot');
    foot.append(el('span', '', data.attribution ?? ''));
    if (data.page?.hasMore) {
      const more = el('button', 'more', 'Cargar más canales');
      more.type = 'button';
      more.addEventListener('click', () => this.#more());
      foot.append(more);
    }

    const scrollLeft = this.#root().querySelector('.box')?.scrollLeft;
    const scrollTop = this.#root().querySelector('.box')?.scrollTop;
    this.#root().replaceChildren(box, foot);
    this.#tick();
    if (!this.#anchored) {
      this.#anchored = true;
      requestAnimationFrame(() => {
        const ppm = parseFloat(getComputedStyle(box).getPropertyValue('--ppm')) || 4;
        box.style.scrollBehavior = 'auto';
        box.scrollLeft = Math.max(0, (now - start) / MIN - 30) * ppm;
        box.style.scrollBehavior = '';
      });
    } else if (scrollLeft !== undefined) {
      box.scrollLeft = scrollLeft;
      box.scrollTop = scrollTop;
    }
  }

  /** Detail panel of one programme, inside the widget (text via textContent only). */
  #detail(channel, programme, base) {
    const dialog = this.shadowRoot.querySelector('dialog');
    const fmt = this.#formatter();
    const s = Date.parse(programme.start);
    const e = Date.parse(programme.end);
    const el = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text) node.textContent = text;
      return node;
    };
    const close = el('button', 'detail-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Cerrar');
    close.addEventListener('click', () => dialog.close());
    const nodes = [close];
    const image = safeUrl(programme.image, base);
    if (image) {
      const img = el('img');
      Object.assign(img, { src: image, alt: '', decoding: 'async' });
      img.onerror = () => img.remove();
      nodes.push(img);
    }
    const body = el('div', 'detail-body');
    const title = el('h2', '', programme.title);
    title.id = 'epg-detail-title';
    const when = el('p', 'detail-when');
    const now = Date.now();
    if (s <= now && now < e) when.append(el('span', 'detail-live', 'En directo'));
    when.append(`${fmt.format(s)} – ${fmt.format(e)}${programme.genre ? ` · ${programme.genre}` : ''}`);
    body.append(el('p', 'detail-ch', channel.name), title, when);
    if (programme.description) body.append(el('p', 'detail-desc', programme.description));
    const url = safeUrl(programme.url, base);
    if (url) {
      const link = el('a', 'detail-link', 'Ver ficha completa');
      // A new tab: the visitor stays on the page that embeds the widget.
      Object.assign(link, { href: url, target: '_blank', rel: 'noopener' });
      body.append(link);
    }
    nodes.push(body);
    dialog.replaceChildren(...nodes);
    if (!dialog.open) dialog.showModal();
    close.focus();
  }

  /** Moves the "now" line and the live/past states without re-rendering. */
  #tick() {
    const data = this.#data;
    const root = this.#root();
    if (!data || !root.querySelector('.box')) return;
    const start = Date.parse(data.window.start);
    const end = Date.parse(data.window.end);
    const now = Date.now();
    const visible = now >= start && now <= end;
    const at = String((now - start) / MIN);
    for (const node of root.querySelectorAll('.now, .tag')) {
      node.hidden = !visible;
      node.style.setProperty('--s', at);
    }
    const tag = root.querySelector('.tag');
    if (tag) tag.textContent = this.#formatter().format(now);
    for (const cell of root.querySelectorAll('.prog')) {
      const s = Number(cell.dataset.start);
      const e = Number(cell.dataset.end);
      cell.classList.toggle('live', s <= now && now < e);
      cell.classList.toggle('past', e <= now);
    }
  }

  /** Roving tabindex: arrows move between programmes, like a grid. */
  #key(event) {
    const [row, col] = event.currentTarget.dataset.cell.split('-').map(Number);
    const root = this.#root();
    const cellAt = (r, c) => root.querySelector(`[data-cell="${r}-${c}"]`);
    let target = null;
    if (event.key === 'ArrowRight') target = cellAt(row, col + 1);
    else if (event.key === 'ArrowLeft') target = cellAt(row, col - 1);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const next = row + (event.key === 'ArrowDown' ? 1 : -1);
      const at = Number(event.currentTarget.dataset.start);
      let best = null;
      for (const cell of root.querySelectorAll(`[data-cell^="${next}-"]`)) {
        if (!best || Math.abs(Number(cell.dataset.start) - at) < Math.abs(Number(best.dataset.start) - at)) best = cell;
      }
      target = best;
    } else return;
    event.preventDefault();
    if (!target) return;
    event.currentTarget.tabIndex = -1;
    target.tabIndex = 0;
    target.focus();
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

if (!customElements.get('epg-grid')) customElements.define('epg-grid', EpgGrid);
export { EpgGrid };
