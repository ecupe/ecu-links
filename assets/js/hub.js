/* MECU Interactive · hub privado (mecu-interactive/hub/)
 *
 * Login real con Supabase Auth (correo y contraseña, o GitHub) y lectura de la fila
 * hub_estado.id = 'tablero', que publica el tablero local de la PC. Lo privado nunca está en el
 * repo: los datos llegan desde Supabase y las reglas RLS de la base deciden quién los ve.
 *
 * Sin configuración (marcadores en hub-config.js):
 *   - en localhost o 127.0.0.1 entra en modo demo con tests/fixtures/hub-demo.json;
 *     ?demo=apagada simula la PC apagada;
 *   - con configuración, ?demo en localhost fuerza el modo demo igual;
 *   - en el sitio publicado avisa que falta configurarlo.
 */
(function () {
  "use strict";

  const CONFIG = Object.assign({ table: "hub_estado", row: "tablero", staleSeconds: 120 }, window.MECU_HUB_CONFIG || {});
  const SUPABASE_JS = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js";
  const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const CONFIGURED = /^https:\/\/[^/]+$/.test(String(CONFIG.supabaseUrl || "").replace(/\/+$/, ""))
    && !!CONFIG.supabaseAnonKey && !/^PEGAR/.test(CONFIG.supabaseAnonKey);
  const DEMO = LOCAL && (!CONFIGURED || /[?&]demo\b/.test(location.search));
  const POLL_MS = 30000;   // respaldo por si el tiempo real se corta
  const TICK_MS = 5000;    // refresca "hace X" y el aviso de PC apagada

  const $ = (id) => document.getElementById(id);
  const body = document.body;

  /* ---------- utilidades ---------- */

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  // PowerShell 5.1 a veces manda los arreglos como {value:[...]} o un elemento suelto.
  function lista(x) {
    if (Array.isArray(x)) return x;
    if (x && typeof x === "object" && Array.isArray(x.value)) return x.value;
    return x == null || x === "" ? [] : [x];
  }
  function num(x) { const n = Number(x); return Number.isFinite(n) ? n : 0; }
  function plural(n, uno, muchos) { return `${n} ${n === 1 ? uno : muchos}`; }
  function dinero(x) {
    if (x == null || x === "") return "—";
    if (typeof x === "string" && !/^-?\d+([.,]\d+)?$/.test(x.trim())) return x;   // ya viene con formato
    const n = Number(String(x).replace(",", "."));
    if (!Number.isFinite(n)) return String(x);
    return "US$ " + n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function cantidad(x) { return Array.isArray(x) || (x && Array.isArray(x.value)) ? lista(x).length : num(x); }
  function enlaceSeguro(url) { return /^https:\/\//i.test(String(url || "")) ? String(url) : ""; }
  function iniciales(s) {
    const p = String(s || "?").replace(/[^\p{L}\p{N} ]/gu, "").trim().split(/\s+/);
    return ((p[0] || "?")[0] + (p[1] ? p[1][0] : (p[0] || "")[1] || "")).toUpperCase();
  }
  function tono(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.codePointAt(0)) % 360; return h; }
  function haceTexto(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `hace ${s} s`;
    const m = Math.round(s / 60);
    if (m < 60) return `hace ${m} min`;
    const h = Math.round(m / 60);
    if (h < 48) return `hace ${h} h`;
    return `hace ${Math.round(h / 24)} días`;
  }
  function fecha(x) {
    if (!x) return null;
    const d = new Date(x);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  let toastTimer = 0;
  function toast(texto) {
    const t = $("toast");
    t.textContent = texto;
    t.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("is-on"), 2600);
  }

  function mostrar(panel) {
    body.dataset.view = panel;
    document.querySelectorAll("[data-panel]").forEach((el) => { el.hidden = el.dataset.panel !== panel; });
    const dentro = panel === "tablero" || panel === "sin-acceso";
    $("salir").hidden = !dentro;
    $("usuario").hidden = !dentro || !$("usuario").textContent;
    $("vivo").hidden = panel !== "tablero";
  }

  /* ---------- tema claro y oscuro (la misma preferencia que el resto del sitio) ---------- */

  (function tema() {
    const boton = $("theme-toggle");
    const pintar = () => {
      const claro = document.documentElement.dataset.theme === "light";
      boton.setAttribute("aria-pressed", String(claro));
      boton.setAttribute("aria-label", claro ? "Cambiar a modo oscuro" : "Cambiar a modo claro");
    };
    boton.addEventListener("click", () => {
      const claro = document.documentElement.dataset.theme !== "light";
      if (claro) document.documentElement.dataset.theme = "light"; else delete document.documentElement.dataset.theme;
      try { localStorage.setItem("ecu-theme", claro ? "light" : "dark"); } catch (_) {}
      pintar();
    });
    pintar();
  })();

  /* ---------- tipos de proyecto ---------- */

  const TIPOS = {
    juego: { nombre: "Juegos", uno: "Juego" },
    app: { nombre: "Apps", uno: "App" },
    web: { nombre: "Webs", uno: "Web" },
    plugin: { nombre: "Plugins", uno: "Plugin" },
    herramienta: { nombre: "Herramientas", uno: "Herramienta" },
    libreria: { nombre: "Librerías", uno: "Librería" },
    otro: { nombre: "Otros", uno: "Otro" },
  };
  const ALIAS = {
    game: "juego", juego: "juego", juegos: "juego", unity: "juego", unreal: "juego", godot: "juego",
    app: "app", aplicacion: "app", "aplicación": "app", mobile: "app", movil: "app", "móvil": "app", desktop: "app",
    web: "web", sitio: "web", pagina: "web", "página": "web", site: "web", website: "web", landing: "web",
    plugin: "plugin", addon: "plugin", extension: "plugin", "extensión": "plugin", mod: "plugin",
    herramienta: "herramienta", tool: "herramienta", cli: "herramienta", bot: "herramienta", script: "herramienta",
    libreria: "libreria", "librería": "libreria", library: "libreria", lib: "libreria", paquete: "libreria", package: "libreria",
  };
  // El tablero manda "tipo" cuando lo detecta en la carpeta del repo. Si no viene, se deduce con
  // pistas del nombre, del remoto y de si Unity está abierto.
  function tipoDe(p) {
    const dado = ALIAS[String(p.tipo || "").toLowerCase().trim()];
    if (dado) return { tipo: dado, deducido: false };
    // Solo el nombre del repo: la URL del remoto siempre dice github.com y confundiría a "web".
    const repo = String((p.git && p.git.remoto) || "").replace(/\.git$/i, "").split(/[/:]/).pop();
    const texto = `${p.id || ""} ${p.nombre || ""} ${repo}`.toLowerCase();
    let tipo = "otro";
    if (p.unity || /unity|unreal|godot|\bgame\b|juego/.test(texto)) tipo = "juego";
    else if (/plugin|addon|add-on|extension|extensi[oó]n|\bmod\b|-mod\b/.test(texto)) tipo = "plugin";
    else if (/\bweb\b|site|sitio|links|landing|p[aá]gina|\.com|\.io\b|-web\b|portfolio/.test(texto)) tipo = "web";
    else if (/\bapp\b|-app\b|mobile|android|ios|desktop|electron|tauri/.test(texto)) tipo = "app";
    else if (/\blib\b|library|librer[ií]a|sdk|package|-core\b/.test(texto)) tipo = "libreria";
    else if (/tool|herramienta|\bcli\b|bot|script|tablero|hub|agente|equipo-ia/.test(texto)) tipo = "herramienta";
    else if (num(p.diarios) > 0) tipo = "juego";   // el tablero nació para seguir juegos
    return { tipo, deducido: true };
  }

  /* ---------- estados de los agentes ---------- */

  const CLASE = { trabajando: "trabajando", termino: "termino", colgado: "colgado", bloqueado: "bloqueado", espera: "espera", sin_reporte: "espera" };
  const NOMBRE = { trabajando: "Trabajando", termino: "Terminó", colgado: "¿Colgado?", bloqueado: "Bloqueado", espera: "En espera", otro: "—" };
  const ORDEN = { trabajando: 0, bloqueado: 1, colgado: 2, termino: 3, espera: 4, otro: 5 };
  const claseDe = (f) => CLASE[f.estado] || "otro";

  /* ---------- pintar ---------- */

  let ultimo = null;            // { datos, actualizado }
  let nombresProyecto = new Map();   // id -> nombre visible (el tablero puede mandar "nombre")
  const np = (id) => nombresProyecto.get(id) || id;
  let filtroTipo = "todos";

  function avatar(id, nombres) {
    if (!id) return `<span class="hub-av nadie" aria-hidden="true">·</span>`;
    const nombre = nombres.get(id) || id;
    return `<span class="hub-av" style="--h:${tono(id)}" title="${esc(nombre)}">${esc(iniciales(nombre))}</span>`;
  }

  function pintarPortada(datos, filas) {
    const trabajando = filas.filter((f) => claseDe(f) === "trabajando");
    const c = conteos(datos, filas);
    let t;
    if (!filas.length) t = "Todavía no hay agentes en el tablero.";
    else if (trabajando.length === 1) t = `<span class="hub-acento">${esc(trabajando[0].nombre)}</span> está trabajando.`;
    else if (trabajando.length > 1) t = `<span class="hub-acento">${trabajando.length} agentes</span> trabajando.`;
    else if (c.termino) t = `${plural(c.termino, "agente terminó", "agentes terminaron")} hace poco.`;
    else t = "El equipo está en espera.";
    if ($("titular")._t !== t) { $("titular").innerHTML = t; $("titular")._t = t; }
  }

  function conteos(datos, filas) {
    const dado = datos.conteos || {};
    const propias = filas.filter((f) => !f._api);
    const api = filas.filter((f) => f._api);
    const contar = (lista_, k) => lista_.filter((f) => claseDe(f) === k).length;
    // The board counts its own rows; agents that report from outside the PC are added on top.
    const v = (clave, k) => (dado[clave] != null ? num(dado[clave]) : contar(propias, k)) + contar(api, k);
    return {
      trabajando: v("trabajando", "trabajando"),
      termino: v("termino", "termino"),
      colgado: v("colgado", "colgado"),
      bloqueado: v("bloqueado", "bloqueado"),
      sinTrabajar: (dado.sinTrabajar != null ? num(dado.sinTrabajar) : contar(propias, "espera") + contar(propias, "otro"))
        + contar(api, "espera") + contar(api, "otro"),
    };
  }

  /* ---------- agentes que avisan desde afuera de la PC (tabla hub_avisos) ---------- */

  let avisos = [];
  const COLGADO_MS = 10 * 60 * 1000;    // "trabajando" sin otro aviso en 10 min: ¿colgado?
  const OLVIDO_MS = 30 * 60 * 1000;     // "termino" hace más de 30 min: vuelve a en espera
  // Same key the board uses for its "api-<clave>" rows, so one agent that reports from the PC
  // and from the cloud shows once: lower case, no accents, only a-z and 0-9.
  function claveAgente(s) {
    return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
  }
  // "hace 20 s", "hace 3 min", "hace 2 h", "ayer": how long ago, in ms (null if it can't tell).
  function msDeHace(t) {
    const m = String(t || "").match(/(\d+)\s*(s|seg|min|m|h|d)/i);
    if (m) return Number(m[1]) * ({ s: 1e3, seg: 1e3, min: 6e4, m: 6e4, h: 36e5, d: 864e5 }[m[2].toLowerCase()] || 6e4);
    if (/ayer/i.test(t)) return 864e5;
    if (/ahora|instante/i.test(t)) return 0;
    return null;
  }
  function sinDuplicados(propias, api, actualizadoTablero) {
    const base = fecha(actualizadoTablero);
    const quitar = new Set();
    const nube = api.filter((n) => {
      const claves = ["api-" + claveAgente(n.nombre), "api-" + claveAgente(n._agente)];
      const pc = propias.find((f) => claves.includes(String(f.id || "")));
      if (!pc) return true;
      const ms = msDeHace(pc.hace);
      const horaPc = base && ms != null ? base.getTime() - ms : null;
      // Keep whichever reported last; the cloud one has an exact time, so it wins a tie or a doubt.
      if (horaPc != null && horaPc > n._hora) return false;
      quitar.add(pc);
      return true;
    });
    return propias.filter((f) => !quitar.has(f)).concat(nube);
  }
  function filasDeAvisos() {
    return lista(avisos).filter((a) => a && a.agente).map((a) => {
      const cuando = fecha(a.actualizado);
      const edad = cuando ? Date.now() - cuando.getTime() : Infinity;
      let estado = a.estado;
      if (estado === "trabajando" && edad > COLGADO_MS) estado = "colgado";
      if (estado === "termino" && edad > OLVIDO_MS) estado = "espera";
      return {
        id: "api-" + a.agente, nombre: a.nombre || a.agente, rol: a.origen || "API", grupo: "AGENTES API",
        auto: true, _api: true, origen: "API · " + (a.origen || a.agente), estado, tarea: a.tarea || "",
        hace: cuando ? haceTexto(edad) : "", proyecto: a.proyecto || "", rama: a.rama || "",
        _agente: a.agente, _hora: cuando ? cuando.getTime() : 0,
      };
    });
  }

  function pintarMetricas(datos, filas) {
    const c = conteos(datos, filas);
    const g = datos.gasto || {};
    const m = [
      ["trabajando", c.trabajando, "trabajando"],
      ["termino", c.termino, "terminaron"],
      ["colgado", c.colgado, "¿colgados?"],
      ["bloqueado", c.bloqueado, "bloqueados"],
      ["espera", c.sinTrabajar, "sin trabajar"],
    ];
    $("metricas").innerHTML =
      m.map(([k, n, txt]) => `<div class="hub-metrica c-${k}${n ? "" : " cero"}"><b>${n}</b><span><i class="hub-punto"></i>${txt}</span></div>`).join("")
      + `<div class="hub-metrica dinero"><b>${esc(dinero(g.hoy))}</b><span>gasto hoy</span></div>`
      + `<div class="hub-metrica dinero"><b>${esc(dinero(g.semana))}</b><span>gasto 7 días</span></div>`;
  }

  // "programador · 3 sesiones" when the board says how many live sessions the agent has.
  function rolDe(f) {
    const n = num(f.sesiones);
    const base = f.rol || f.origen || "";
    return n > 0 ? `${base}${base ? " · " : ""}${plural(n, "sesión", "sesiones")}` : base;
  }

  // Model and effort of an agent: from its live session, its API report or its vault note.
  const EFFORT = { minimal: "mínimo", low: "bajo", medium: "medio", high: "alto", xhigh: "muy alto", max: "máximo" };
  function effortDe(f) { const e = String(f.effort || "").toLowerCase(); return e ? EFFORT[e] || e : ""; }
  function modeloTexto(f) {
    const m = String(f.modelo || "");
    const e = effortDe(f);
    return [m, e ? `effort ${e}` : ""].filter(Boolean).join(" · ");
  }
  // The role without repeating a model it already names (background jobs say "Segundo plano · Opus 5.5").
  function rolSinModelo(f) {
    const r = rolDe(f);
    const m = String(f.modelo || "");
    return m && r.includes(m) ? r.replace(` · ${m}`, "").replace(m, "").trim() : r;
  }
  function modeloChip(f) {
    const t = modeloTexto(f);
    return t ? `<span class="hub-chip modelo" title="Modelo y effort con los que trabaja">${esc(t)}</span>` : "";
  }

  function tarjetaAgente(f) {
    const c = claseDe(f);
    const chips = [];
    const mc = modeloChip(f);
    if (mc) chips.push(mc);
    // Sessions the dashboard found on its own (any AI tool, in any folder) say what and where.
    if (f.origen) chips.push(`<span class="hub-chip origen">${esc(f.origen)}</span>`);
    if (f.proyecto) chips.push(`<span class="hub-chip">${esc(np(f.proyecto))}</span>`);
    else if (f.carpeta) chips.push(`<span class="hub-chip carpeta">${esc(f.carpeta)}</span>`);
    else if (f.auto || f.origen) chips.push(`<span class="hub-chip">Sin proyecto</span>`);
    if (f.rama) chips.push(`<span class="hub-chip rama">${esc(f.rama)}</span>`);
    const pend = cantidad(f.pendientes);
    if (pend) chips.push(`<span class="hub-chip">${plural(pend, "pendiente", "pendientes")}</span>`);
    if (f.costoHoy != null && f.costoHoy !== "" && num(f.costoHoy) !== 0) chips.push(`<span class="hub-chip">${esc(dinero(f.costoHoy))} hoy</span>`);
    const cm = f.commit && typeof f.commit === "object" ? f.commit : null;
    const commit = cm && cm.hash
      ? `<p class="hub-ultimo" title="${esc(cm.asunto)}">Último commit <code>${esc(cm.hash)}</code> ${esc(cm.asunto)}${cm.hace ? ` · ${esc(cm.hace)}` : ""}</p>` : "";
    return `<article class="hub-agente c-${c}">
      <div class="hub-estado"><i class="hub-punto"></i>${esc(NOMBRE[c])}<span>${esc(f.hace || "")}</span></div>
      <h3>${esc(f.nombre || f.id)}</h3>
      <p class="hub-rol">${esc(rolSinModelo(f))}</p>
      ${f.tarea ? `<p class="hub-tarea">${esc(f.tarea)}</p>` : ""}
      ${chips.length ? `<div class="hub-chips">${chips.join("")}</div>` : ""}
      ${commit}
    </article>`;
  }

  function gitHtml(g, nombres) {
    if (!g || typeof g !== "object") return `<p class="hub-muted hub-sin-git">Sin git en la carpeta.</p>`;
    const cambios = num(g.cambios);
    const sync = [];
    if (num(g.adelante)) sync.push(`↑${num(g.adelante)}`);
    if (num(g.atras)) sync.push(`↓${num(g.atras)}`);
    const remoto = enlaceSeguro(g.remoto);
    let h = `<div class="hub-git"><div class="hub-git-linea">
      <span class="hub-chip rama">${esc(g.rama || "?")}</span>
      ${sync.length ? `<span class="hub-chip" title="Sin subir ↑ · Por bajar ↓">${sync.join(" ")}</span>` : ""}
      ${cambios ? `<span class="hub-sucio">${plural(cambios, "cambio sin commitear", "cambios sin commitear")}</span>` : `<span class="hub-limpio">Al día</span>`}
      ${remoto ? `<a class="hub-link" href="${esc(remoto)}" target="_blank" rel="noopener noreferrer">Repo ↗</a>` : ""}
    </div>`;
    const ramas = lista(g.ramas).filter((r) => r && r.agente).slice(0, 4);
    if (ramas.length) {
      h += `<h4>Ramas de los agentes</h4><ul>`;
      for (const r of ramas) {
        h += `<li>${avatar(r.agente, nombres)}<span class="que"><code>${esc(r.nombre)}</code> <small>${esc(r.asunto || "")}</small></span><span class="cuando">${esc(r.hace || "")}</span></li>`;
      }
      h += `</ul>`;
    }
    const commits = lista(g.commits).filter(Boolean).slice(0, 4);
    if (commits.length) {
      h += `<h4>Últimos commits</h4><ul>`;
      for (const c of commits) {
        const ag = lista(c.agentes);
        const quien = ag.length ? ag.map((a) => nombres.get(a) || a).join(", ") : (c.autor || "");
        h += `<li>${avatar(ag[0], nombres)}<span class="que" title="${esc(c.asunto)}"><code>${esc(c.hash)}</code> ${esc(c.asunto)}${quien ? ` <small>· ${esc(quien)}</small>` : ""}</span><span class="cuando">${esc(c.hace || "")}</span></li>`;
      }
      h += `</ul>`;
    }
    return h + `</div>`;
  }

  function tareasHtml(p, nombres) {
    const tareas = lista(p.tareas).filter((t) => t && t.texto);
    if (!tareas.length) return "";
    const abiertas = tareas.filter((t) => !t.hecho);
    const hechas = tareas.length - abiertas.length;
    const items = [...abiertas, ...tareas.filter((t) => t.hecho)].slice(0, 6).map((t) =>
      `<li class="${t.hecho ? "hecho" : ""}"><i aria-hidden="true"></i><span>${esc(t.texto)}</span>${lista(t.agentes).map((a) => avatar(a, nombres)).join("")}</li>`).join("");
    return `<div class="hub-tareas"><h4>Tareas <small>${hechas}/${tareas.length} hechas</small></h4><ul>${items}</ul></div>`;
  }

  /* ---------- notas de cada proyecto (carpeta Docs) y la bóveda de Obsidian ---------- */

  // Same layout as the local board's note map: linked notes pull together, the rest spread out,
  // and the same data always gives the same drawing.
  const MAPA_W = 300, MAPA_H = 130;
  function acomodar(n, enlaces) {
    const x = new Float64Array(n), y = new Float64Array(n);
    if (n === 0) return { x, y };
    if (n === 1) { x[0] = MAPA_W / 2; y[0] = MAPA_H / 2; return { x, y }; }
    const R = Math.min(MAPA_W, MAPA_H) / 2;
    for (let i = 0; i < n; i++) {
      const r = R * Math.sqrt((i + 0.5) / n), a = i * 2.39996323;
      x[i] = r * Math.cos(a); y[i] = r * Math.sin(a);
    }
    const k = Math.sqrt(MAPA_W * MAPA_H / n) * 0.55;
    const dx = new Float64Array(n), dy = new Float64Array(n);
    const pasos = n > 80 ? 160 : 240;
    let t = Math.min(MAPA_W, MAPA_H) / 6;
    for (let s = 0; s < pasos; s++) {
      dx.fill(0); dy.fill(0);
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          let ex = x[i] - x[j], ey = y[i] - y[j];
          let d2 = ex * ex + ey * ey;
          if (d2 < 0.01) { ex = 0.1 + (i % 3) * 0.05; ey = 0.1; d2 = ex * ex + ey * ey; }
          const f = k * k / d2;
          dx[i] += ex * f; dy[i] += ey * f; dx[j] -= ex * f; dy[j] -= ey * f;
        }
      }
      for (const [a, b] of enlaces) {
        const ex = x[a] - x[b], ey = y[a] - y[b];
        const f = Math.sqrt(ex * ex + ey * ey) / k;
        dx[a] -= ex * f; dy[a] -= ey * f; dx[b] += ex * f; dy[b] += ey * f;
      }
      for (let i = 0; i < n; i++) {
        dx[i] -= x[i] * 0.12; dy[i] -= y[i] * 0.12;
        const m = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]) || 1;
        const paso = Math.min(m, t);
        x[i] += dx[i] / m * paso; y[i] += dy[i] / m * paso;
      }
      t *= 0.975;
    }
    const pad = 10;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      if (x[i] < x0) x0 = x[i]; if (x[i] > x1) x1 = x[i];
      if (y[i] < y0) y0 = y[i]; if (y[i] > y1) y1 = y[i];
    }
    const sx = x1 - x0 > 0.001 ? (MAPA_W - 2 * pad) / (x1 - x0) : 0;
    const sy = y1 - y0 > 0.001 ? (MAPA_H - 2 * pad) / (y1 - y0) : 0;
    for (let i = 0; i < n; i++) {
      x[i] = sx ? pad + (x[i] - x0) * sx : MAPA_W / 2;
      y[i] = sy ? pad + (y[i] - y0) * sy : MAPA_H / 2;
    }
    return { x, y };
  }

  const mapas = new Map();   // project id -> { firma, html }: the layout only runs when the notes change
  function notasHtml(p) {
    const notas = p.notas;
    if (!notas || typeof notas !== "object") return "";
    if (!notas.hayDocs) return `<p class="hub-notas-pie hub-muted">Sin carpeta Docs.</p>`;
    const firma = JSON.stringify(notas);
    const previo = mapas.get(p.id);
    if (previo && previo.firma === firma) return previo.html;
    const nodos = lista(notas.nodos).filter(Boolean);
    const n = nodos.length;
    const enlaces = lista(notas.enlaces).map(lista)
      .filter((e) => e.length === 2 && e[0] >= 0 && e[1] >= 0 && e[0] < n && e[1] < n && e[0] !== e[1]);
    const total = num(notas.total) || n;
    const totalEnlaces = num(notas.enlacesTotal) || enlaces.length;
    let html = `<div class="hub-notas"><h4>Notas del proyecto <small>${plural(total, "nota", "notas")} · ${plural(totalEnlaces, "enlace", "enlaces")}</small></h4>`;
    if (n) {
      const { x, y } = acomodar(n, enlaces);
      const grado = nodos.map(() => 0);
      for (const [a, b] of enlaces) { grado[a]++; grado[b]++; }
      let svg = `<svg class="hub-mapa" viewBox="0 0 ${MAPA_W} ${MAPA_H}" role="img" aria-label="Mapa de ${plural(n, "nota", "notas")} de ${esc(p.nombre || p.id)}">`;
      for (const [a, b] of enlaces) svg += `<line x1="${x[a].toFixed(1)}" y1="${y[a].toFixed(1)}" x2="${x[b].toFixed(1)}" y2="${y[b].toFixed(1)}"/>`;
      nodos.forEach((nd, i) => {
        const r = (1.8 + Math.min(3.2, Math.sqrt(grado[i]) * 0.85)).toFixed(1);
        const titulo = `${nd.nombre || nd.ruta || "nota"}${grado[i] ? ` · ${plural(grado[i], "enlace", "enlaces")}` : ""}`;
        svg += `<circle cx="${x[i].toFixed(1)}" cy="${y[i].toFixed(1)}" r="${r}"><title>${esc(titulo)}</title></circle>`;
      });
      html += svg + `</svg>`;
      if (total > n) html += `<p class="hub-notas-pie hub-muted">Se dibujan las ${n} más enlazadas.</p>`;
    }
    html += `</div>`;
    mapas.set(p.id, { firma, html });
    return html;
  }

  function pintarObsidian(o) {
    const sec = $("obsidian-sec");
    if (!o || typeof o !== "object") { sec.hidden = true; return; }
    sec.hidden = false;
    $("nota-obs").textContent = o.editada ? `Editada ${o.editada}` : "";
    if (o.existe === false) {
      $("obsidian").innerHTML = `<p class="hub-muted">No se encontró la bóveda ${esc(o.nombre || "")} en la PC.</p>`;
      return;
    }
    const cifra = (n, uno, muchos) => `<div class="hub-obs-cifra"><b>${num(n)}</b><span>${num(n) === 1 ? uno : muchos}</span></div>`;
    const recientes = lista(o.recientes).filter((r) => r && r.titulo).slice(0, 6);
    // obsidian:// only opens on the PC that has the vault, so the button shows on desktops only.
    const abrir = /^obsidian:\/\//i.test(String(o.abrir || ""))
      ? `<a class="btn btn-ghost btn-small hub-obs-abrir" href="${esc(o.abrir)}">Abrir en Obsidian</a>
         <span class="hub-obs-solo">Abre la bóveda en la PC donde está instalada.</span>` : "";
    $("obsidian").innerHTML = `
      <div class="hub-obs-top"><div><p class="hub-obs-nombre">${esc(o.nombre || "Bóveda")}</p>
        <p class="hub-muted">La bóveda del equipo: agentes, proyectos y pendientes.</p></div>
        <div class="hub-obs-acciones">${abrir}</div></div>
      <div class="hub-obs-cifras">${cifra(o.notas, "nota", "notas")}${cifra(o.agentes, "agente", "agentes")}${cifra(o.proyectos, "proyecto", "proyectos")}${cifra(o.pendientes, "pendiente", "pendientes")}</div>
      ${recientes.length ? `<h4>Notas editadas hace poco</h4><ul class="hub-obs-recientes">${recientes.map((r) =>
        `<li><span class="t">${esc(r.titulo)}</span>${r.carpeta ? `<small>${esc(r.carpeta)}</small>` : ""}<span class="cuando">${esc(r.hace || "")}</span></li>`).join("")}</ul>` : ""}`;
  }

  function pintarProyectos(proyectos, filas) {
    const nombres = new Map(filas.map((f) => [f.id, f.nombre || f.id]));
    const conTipo = proyectos.map((p) => Object.assign({ _t: tipoDe(p) }, p));
    const presentes = Object.keys(TIPOS).filter((k) => conTipo.some((p) => p._t.tipo === k));
    if (filtroTipo !== "todos" && !presentes.includes(filtroTipo)) filtroTipo = "todos";
    const segs = [["todos", `Todos <small>${conTipo.length}</small>`],
      ...presentes.map((k) => [k, `${TIPOS[k].nombre} <small>${conTipo.filter((p) => p._t.tipo === k).length}</small>`])];
    $("tipos").innerHTML = segs.map(([k, txt]) =>
      `<button type="button" data-tipo="${k}" class="${filtroTipo === k ? "on" : ""}" aria-pressed="${filtroTipo === k}">${txt}</button>`).join("");

    if (!conTipo.length) { $("proyectos").innerHTML = `<div class="hub-card hub-vacio">Todavía no hay proyectos en el tablero.</div>`; return; }
    let html = "";
    for (const k of presentes) {
      if (filtroTipo !== "todos" && filtroTipo !== k) continue;
      const grupo = conTipo.filter((p) => p._t.tipo === k);
      html += `<div class="hub-grupo-tipo" data-grupo="${k}"><h3 class="hub-grupo-t">${TIPOS[k].nombre}<span>${grupo.length}</span></h3><div class="hub-proyectos">`;
      for (const p of grupo) {
        const suyos = filas.filter((f) => f.proyecto === p.id);
        const activos = suyos.filter((f) => ["trabajando", "bloqueado", "colgado"].includes(claseDe(f)));
        const chips = [`<span class="hub-chip tipo t-${k}" title="${p._t.deducido ? "Deducido por el nombre: el tablero no mandó el tipo" : "Detectado por el tablero"}">${TIPOS[k].uno}${p._t.deducido ? " ·?" : ""}</span>`];
        if (p.motor) chips.push(`<span class="hub-chip">${esc(p.motor)}</span>`);
        if (p.unity) chips.push(`<span class="hub-chip c-trabajando">Unity abierto</span>`);
        chips.push(`<span class="hub-chip">${plural(num(p.diarios), "diario", "diarios")}</span>`);
        const gasto = (p.gastoHoy != null || p.gasto7d != null)
          ? `<div class="hub-p-gasto"><span>Hoy <b>${esc(dinero(p.gastoHoy))}</b></span><span>7 días <b>${esc(dinero(p.gasto7d))}</b></span></div>` : "";
        html += `<article class="hub-proyecto" data-proyecto="${esc(p.id)}" tabindex="0" title="Entrar a ${esc(p.nombre || p.id)}: cambios, commits y notas">
          <div class="hub-p-top"><h3>${esc(p.nombre || p.id)}</h3><div class="hub-chips">${chips.join("")}</div></div>
          <p class="hub-p-estado">${activos.length ? activos.map((f) => `<span class="c-${claseDe(f)}"><i class="hub-punto"></i>${esc(f.nombre)}</span>`).join("") : `<span class="hub-muted">Sin agentes trabajando acá</span>`}</p>
          ${gitHtml(p.git, nombres)}
          ${notasHtml(p)}
          ${tareasHtml(p, nombres)}
          ${gasto}
          <button class="btn btn-small hub-push hub-entrar" type="button" data-entrar="${esc(p.id)}">Entrar →</button>
        </article>`;
      }
      html += `</div></div>`;
    }
    $("proyectos").innerHTML = html;
  }

  function pintarPendientes(proyectos, filas, generales) {
    const nombres = new Map(filas.map((f) => [f.id, f.nombre || f.id]));
    const items = [];
    // Pendientes.md of the vault: the team's general list, first.
    for (const t of lista(generales)) {
      const texto = typeof t === "string" ? t : t && t.texto;
      if (texto && !(t && t.hecho)) items.push({ proyecto: "General", texto, agentes: lista(t && t.agentes) });
    }
    for (const p of proyectos) {
      for (const t of lista(p.tareas)) {
        if (t && t.texto && !t.hecho) items.push({ proyecto: p.nombre || p.id, texto: t.texto, agentes: lista(t.agentes) });
      }
    }
    // Pendientes que cada agente informa por su cuenta (número o lista de textos).
    for (const f of filas) {
      const pend = f.pendientes;
      if (Array.isArray(pend) || (pend && Array.isArray(pend.value))) {
        for (const x of lista(pend)) {
          const texto = typeof x === "string" ? x : x && (x.texto || x.titulo);
          if (texto && !items.some((i) => i.texto === texto)) items.push({ proyecto: np(f.proyecto || ""), texto, agentes: [f.id] });
        }
      }
    }
    $("nota-pend").textContent = items.length ? plural(items.length, "abierto", "abiertos") : "";
    $("pendientes").innerHTML = items.length
      ? `<ul class="hub-pend">${items.slice(0, 14).map((i) => `<li><i aria-hidden="true"></i><span>${esc(i.texto)}${i.proyecto ? ` <small>${esc(i.proyecto)}</small>` : ""}</span>${i.agentes.map((a) => avatar(a, nombres)).join("")}</li>`).join("")}</ul>`
        + (items.length > 14 ? `<p class="hub-muted hub-mas">y ${items.length - 14} más</p>` : "")
      : `<p class="hub-muted">No hay pendientes abiertos.</p>`;
  }

  function pintarGasto(datos, proyectos, filas) {
    const g = datos.gasto || {};
    const porProyecto = proyectos.filter((p) => p.gasto7d != null || p.gastoHoy != null)
      .map((p) => ({ id: p.nombre || p.id, hoy: num(p.gastoHoy), semana: num(p.gasto7d), hoyTxt: p.gastoHoy, semanaTxt: p.gasto7d }))
      .sort((a, b) => b.semana - a.semana);
    const max = Math.max(0.0001, ...porProyecto.map((p) => p.semana));
    const porAgente = filas.filter((f) => num(f.costoHoy) > 0).sort((a, b) => num(b.costoHoy) - num(a.costoHoy)).slice(0, 5);
    $("nota-gasto").textContent = g.hoy != null ? `${dinero(g.hoy)} hoy` : "";
    let h = `<div class="hub-gasto-tot"><div><span>Hoy</span><b>${esc(dinero(g.hoy))}</b></div><div><span>Últimos 7 días</span><b>${esc(dinero(g.semana))}</b></div></div>`;
    if (porProyecto.length) {
      h += `<h4>Por proyecto · 7 días</h4><ul class="hub-barras">${porProyecto.map((p) =>
        `<li><span class="n">${esc(p.id)}</span><span class="b"><i style="transform:scaleX(${(p.semana / max).toFixed(3)})"></i></span><span class="v">${esc(dinero(p.semanaTxt))}</span></li>`).join("")}</ul>`;
    }
    if (porAgente.length) {
      h += `<h4>Por agente · hoy</h4><ul class="hub-barras">${porAgente.map((f) =>
        `<li><span class="n">${esc(f.nombre || f.id)}</span><span class="b"><i style="transform:scaleX(${(num(f.costoHoy) / num(porAgente[0].costoHoy)).toFixed(3)})"></i></span><span class="v">${esc(dinero(f.costoHoy))}</span></li>`).join("")}</ul>`;
    }
    $("gasto").innerHTML = h;
  }

  function pintarEquipo(filas) {
    const grupos = new Map();
    // Detected sessions first: they are what is happening right now outside the vault's list.
    for (const f of filas.filter((x) => x.auto && !x.sub)) {
      const g = f.grupo || "Sesiones detectadas";
      if (!grupos.has(g)) grupos.set(g, []);
    }
    for (const f of filas) {
      const g = f.grupo || (f.auto ? "Sesiones detectadas" : "Sin grupo");
      if (!grupos.has(g)) grupos.set(g, []);
      grupos.get(g).push(f);
    }
    let h = "";
    for (const [g, fs] of grupos) {
      const activos = fs.filter((f) => claseDe(f) !== "espera" && claseDe(f) !== "otro").length;
      const sesiones = fs.every((f) => f.auto);
      const cuenta = (k) => fs.filter((f) => claseDe(f) === k).length;
      const resumen = sesiones
        ? [`${plural(cuenta("trabajando"), "activa", "activas")}`, `${cuenta("espera")} en espera`,
           cuenta("termino") ? `${plural(cuenta("termino"), "cerrada", "cerradas")} hace poco` : ""].filter(Boolean).join(" · ")
        : `${plural(fs.length, "agente", "agentes")}${activos ? ` · ${activos} activos` : ""}`;
      h += `<div class="hub-grupo${sesiones ? " hub-grupo-sesiones" : ""}"><h3 class="hub-grupo-t">${esc(g)}<span>${resumen}</span></h3><div class="hub-card hub-filas">`;
      for (const f of fs) {
        const c = claseDe(f);
        h += `<div class="hub-fila c-${c}${f.sub ? " sub" : ""}">
          <i class="hub-punto"></i>
          <span class="nombre">${esc(f.nombre || f.id)}</span>
          <span class="rol">${esc(rolSinModelo(f))}${modeloTexto(f) ? `<small class="hub-modelo">${esc(modeloTexto(f))}</small>` : ""}</span>
          <span class="tarea">${f.rama ? `<span class="hub-chip rama">${esc(f.rama)}</span>` : ""}${esc(f.tarea || (f.carpeta ? `${NOMBRE[c]} en ${f.carpeta}` : NOMBRE[c]))}</span>
          <span class="costo">${num(f.costoHoy) ? esc(dinero(f.costoHoy)) : ""}</span>
          <span class="hace">${esc(f.hace || "")}</span>
        </div>`;
      }
      h += `</div></div>`;
    }
    $("equipo").innerHTML = h || `<div class="hub-card hub-vacio">No hay agentes en la bóveda.</div>`;
    $("nota-equipo").textContent = plural(filas.length, "agente", "agentes");
  }

  function pintar(fila) {
    ultimo = fila;
    const datos = fila.datos && typeof fila.datos === "object" ? fila.datos : {};
    const filas = sinDuplicados(lista(datos.filas).filter((f) => f && (f.id || f.nombre)), filasDeAvisos(),
                                fila.actualizado || datos.actualizado);
    const proyectos = lista(datos.proyectos).filter((p) => p && p.id);
    nombresProyecto = new Map(proyectos.filter((p) => p.nombre).map((p) => [p.id, String(p.nombre)]));
    // A detected session that hangs from its agent (auto + sub) is already told by the agent's card.
    let agente = null;
    const cubiertas = new Set();
    for (const f of filas) {
      if (!f.sub) agente = f;
      else if (f.auto && agente && agente.grupo === f.grupo && !["espera", "otro"].includes(claseDe(agente))) cubiertas.add(f);
    }
    pintarPortada(datos, filas.filter((f) => !cubiertas.has(f)));
    pintarMetricas(datos, filas);
    const activos = filas.filter((f) => !["espera", "otro"].includes(claseDe(f)) && !cubiertas.has(f))
      .sort((a, b) => ORDEN[claseDe(a)] - ORDEN[claseDe(b)]);
    $("ahora").innerHTML = activos.length ? activos.map(tarjetaAgente).join("")
      : `<div class="hub-card hub-vacio">Nadie está trabajando ahora. Cuando un agente avise, aparece acá.</div>`;
    $("nota-ahora").textContent = activos.length ? plural(activos.length, "agente activo", "agentes activos") : "";
    pintarProyectos(proyectos, filas);
    pintarPendientes(proyectos, filas, datos.pendientes);
    pintarObsidian(datos.obsidian);
    pintarGasto(datos, proyectos, filas);
    pintarEquipo(filas);
    reloj();
    pintarVista();
  }

  /* ---------- un proyecto por dentro: archivos sin commitear, commit y push ---------- */

  // Lo pide el hub y lo hace la PC: hub_pedir_git deja el pedido en Supabase, el tablero lo toma.
  let vistaId = "";
  let pedido = null;   // { id, proyecto, push, estado, resultado }
  const LETRA = { modificado: "M", nuevo: "N", borrado: "B", renombrado: "R", conflicto: "!" };
  const ESTADO_ARCH = { modificado: "Modificado", nuevo: "Nuevo", borrado: "Borrado", renombrado: "Renombrado", conflicto: "En conflicto" };

  function datosActuales() { return ultimo && ultimo.datos && typeof ultimo.datos === "object" ? ultimo.datos : {}; }
  function proyectoVista() {
    return vistaId ? lista(datosActuales().proyectos).find((p) => p && p.id === vistaId) || null : null;
  }
  function pcApagada() { return body.classList.contains("hub-viejo"); }

  function abrirProyecto(id, sinHistoria) {
    if (!id || !lista(datosActuales().proyectos).some((p) => p && p.id === id)) return;
    if (vistaId !== id) { $("v-msj").value = ""; if (!pedido || pedido.proyecto !== id) mostrarPedido(null); }
    vistaId = id;
    body.classList.add("hub-en-proyecto");
    $("vista").hidden = false;
    const hash = "#proyecto=" + encodeURIComponent(id);
    if (!sinHistoria && location.hash !== hash) history.pushState(null, "", location.pathname + location.search + hash);
    pintarVista();
    window.scrollTo({ top: 0 });
    $("v-volver").focus({ preventScroll: true });
  }

  function cerrarProyecto(sinHistoria) {
    if (!vistaId) return;
    const id = vistaId;
    vistaId = "";
    body.classList.remove("hub-en-proyecto");
    $("vista").hidden = true;
    if (!sinHistoria && location.hash.startsWith("#proyecto=")) history.pushState(null, "", location.pathname + location.search);
    requestAnimationFrame(() => {
      const t = [...document.querySelectorAll("#proyectos [data-proyecto]")].find((x) => x.dataset.proyecto === id);
      if (t) { t.scrollIntoView({ block: "center" }); t.focus({ preventScroll: true }); }
    });
  }

  function desdeEnlace() {
    if (!ultimo) return;
    const m = location.hash.match(/^#proyecto=(.+)$/);
    if (m) abrirProyecto(decodeURIComponent(m[1]), true);
    else if (vistaId) cerrarProyecto(true);
  }

  function archivoHtml(a) {
    const corte = a.ruta.lastIndexOf("/");
    const dir = corte >= 0 ? a.ruta.slice(0, corte + 1) : "";
    let lineas = "<span></span>";
    if (a.sensible) lineas = `<span class="hub-chip" title="Puede tener claves: no se muestra ni se sube">Con claves · queda afuera</span>`;
    else if (a.binario) lineas = `<span class="hub-lineas">binario</span>`;
    else if (a.mas != null) lineas = `<span class="hub-lineas"><span class="m">+${num(a.mas)}</span> <span class="q">−${num(a.menos)}</span></span>`;
    return `<li class="hub-archivo e-${esc(a.estado)}${a.sensible ? " sensible" : ""}" title="${esc(ESTADO_ARCH[a.estado] || a.estado)}">
      <span class="hub-letra">${LETRA[a.estado] || "·"}</span>
      <span class="hub-ruta">${dir ? `<small>${esc(dir)}</small>` : ""}${esc(a.ruta.slice(corte + 1))}${a.antes ? ` <small>← ${esc(a.antes)}</small>` : ""}</span>
      ${lineas}</li>`;
  }

  function cambiosHtml(p) {
    const g = p.git && typeof p.git === "object" ? p.git : null;
    if (!g) return `<h3>Cambios</h3><p class="hub-muted hub-sin-git">Sin git en la carpeta.</p>`;
    const arch = lista(g.archivos).filter((a) => a && a.ruta);
    const total = num(g.cambios) || arch.length;
    const sync = [];
    if (num(g.adelante)) sync.push(`↑${num(g.adelante)}`);
    if (num(g.atras)) sync.push(`↓${num(g.atras)}`);
    const remoto = enlaceSeguro(g.remoto);
    let h = `<div class="hub-v-git"><span class="hub-chip rama">${esc(g.rama || "?")}</span>
      ${sync.length ? `<span class="hub-chip" title="Sin subir ↑ · Por bajar ↓">${sync.join(" ")}</span>` : ""}
      ${remoto ? `<a class="hub-link" href="${esc(remoto)}" target="_blank" rel="noopener noreferrer">Repo ↗</a>` : ""}</div>`;
    h += `<h3>Cambios sin commitear <small>${total ? plural(total, "archivo", "archivos") : ""}</small></h3>`;
    if (!total) return h + `<p class="hub-todo-ok">Todo commiteado.${num(g.adelante) ? ` Quedan ${plural(num(g.adelante), "commit", "commits")} sin subir.` : ""}</p>`;
    if (!arch.length) return h + `<p class="hub-muted">El tablero de la PC todavía no manda el detalle de los archivos.</p>`;
    h += `<ul class="hub-archivos">${arch.map(archivoHtml).join("")}</ul>`;
    if (total > arch.length) h += `<p class="hub-muted hub-mas">Se ven ${arch.length} de ${total}. El commit lleva todos, menos los que pueden tener claves.</p>`;
    return h;
  }

  function sugerencia(arch) {
    const ok = arch.filter((a) => !a.sensible);
    const nombre = (a) => a.ruta.slice(a.ruta.lastIndexOf("/") + 1);
    if (ok.length === 1) return (ok[0].estado === "nuevo" ? "Agrega " : ok[0].estado === "borrado" ? "Borra " : "Actualiza ") + nombre(ok[0]);
    return `Cambios en ${ok.length} archivos: ${ok.slice(0, 3).map(nombre).join(", ")}${ok.length > 3 ? "…" : ""}`;
  }

  const pedidoAbierto = () => !!(pedido && ["enviando", "pendiente", "en_curso"].includes(pedido.estado));

  function actualizarCaja(p) {
    const g = p.git && typeof p.git === "object" ? p.git : null;
    const arch = g ? lista(g.archivos).filter((a) => a && a.ruta) : [];
    const total = g ? num(g.cambios) || arch.length : 0;
    const sensibles = arch.filter((a) => a.sensible).length;
    const van = Math.max(0, total - sensibles);
    const conPedido = pedido && pedido.proyecto === p.id;
    $("v-caja").hidden = !g || (!total && !conPedido);
    if ($("v-caja").hidden) return;
    $("v-msj").placeholder = total ? sugerencia(arch) : "";
    const rama = String(g.rama || "");
    const apagada = pcApagada();
    $("v-aviso").textContent = apagada ? "La PC está apagada: los botones vuelven cuando el tablero publique."
      : !total ? "" : van ? `Van ${plural(van, "archivo", "archivos")}${sensibles ? ` · ${sensibles} con claves quedan afuera` : ""}`
      : "Solo hay archivos que pueden tener claves: no se commitean desde acá.";
    $("v-push").textContent = `Commit y push a ${rama || "la rama"}`;
    const no = apagada || pedidoAbierto() || !van || !rama || rama === "HEAD suelta";
    $("v-commit").disabled = no;
    $("v-push").disabled = no || !g.remoto;
  }

  function ladoHtml(p, nombres) {
    let h = "";
    const g = p.git && typeof p.git === "object" ? p.git : null;
    if (g) {
      const commits = lista(g.commits).filter(Boolean);
      const ramas = lista(g.ramas).filter(Boolean);
      h += `<div class="hub-card"><h3>Últimos commits</h3><div class="hub-git">`;
      h += commits.length ? `<ul>${commits.map((c) => {
        const ag = lista(c.agentes);
        const quien = ag.length ? ag.map((a) => nombres.get(a) || a).join(", ") : (c.autor || "");
        return `<li>${avatar(ag[0], nombres)}<span class="que" title="${esc(c.asunto)}"><code>${esc(c.hash)}</code> ${esc(c.asunto)}${quien ? ` <small>· ${esc(quien)}</small>` : ""}</span><span class="cuando">${esc(c.hace || "")}</span></li>`;
      }).join("")}</ul>` : `<p class="hub-muted">Todavía no hay commits.</p>`;
      if (ramas.length) {
        h += `<h4>Ramas</h4><ul>${ramas.map((r) => `<li>${avatar(r.agente, nombres)}<span class="que"><code>${esc(r.nombre)}</code>${r.actual ? " <small>· actual</small>" : ""} <small>${esc(r.asunto || "")}</small></span><span class="cuando">${esc(r.hace || "")}</span></li>`).join("")}</ul>`;
      }
      h += `</div></div>`;
    }
    const notas = notasHtml(p);
    if (notas) h += `<div class="hub-card">${notas}</div>`;
    const tareas = tareasHtml(p, nombres);
    if (tareas) h += `<div class="hub-card">${tareas}</div>`;
    return h;
  }

  function pintarVista() {
    if (!vistaId) return;
    const p = proyectoVista();
    if (!p) { cerrarProyecto(); return; }
    const filas = lista(datosActuales().filas).filter((f) => f && (f.id || f.nombre));
    const nombres = new Map(filas.map((f) => [f.id, f.nombre || f.id]));
    const t = tipoDe(p);
    const chips = [`<span class="hub-chip tipo t-${t.tipo}">${TIPOS[t.tipo].uno}${t.deducido ? " ·?" : ""}</span>`];
    if (p.motor) chips.push(`<span class="hub-chip">${esc(p.motor)}</span>`);
    if (p.unity) chips.push(`<span class="hub-chip c-trabajando">Unity abierto</span>`);
    if (p.gasto7d != null) chips.push(`<span class="hub-chip">${esc(dinero(p.gasto7d))} en 7 días</span>`);
    const activos = filas.filter((f) => f.proyecto === p.id && ["trabajando", "bloqueado", "colgado", "termino"].includes(claseDe(f)));
    const cab = `<div class="hub-v-titulo"><h2 id="v-nombre">${esc(p.nombre || p.id)}</h2><div class="hub-chips">${chips.join("")}</div></div>
      <p class="hub-p-estado">${activos.length ? activos.map((f) => `<span class="c-${claseDe(f)}"><i class="hub-punto"></i>${esc(f.nombre)} · ${esc(NOMBRE[claseDe(f)].toLowerCase())}${modeloTexto(f) ? ` <small class="hub-modelo">${esc(modeloTexto(f))}</small>` : ""}</span>`).join("") : `<span class="hub-muted">Sin agentes trabajando acá</span>`}</p>`;
    // Solo se reescribe lo que cambió: así no se pierde la posición de la lista.
    const poner = (el, html) => { if (el._html !== html) { el.innerHTML = html; el._html = html; } };
    poner($("v-cab"), cab);
    poner($("v-cambios"), cambiosHtml(p));
    poner($("v-lado"), ladoHtml(p, nombres));
    actualizarCaja(p);
  }

  function mostrarPedido(pd) {
    pedido = pd;
    const r = $("v-res");
    if (!pd) { r.textContent = ""; r.className = "hub-commit-res"; return; }
    const txt = {
      enviando: "Mandando el pedido…",
      pendiente: "Pedido enviado. Esperando a que la PC lo tome…",
      en_curso: pd.push ? "La PC está haciendo el commit y subiéndolo…" : "La PC está haciendo el commit…",
    }[pd.estado];
    r.className = "hub-commit-res " + (pd.estado === "ok" ? "ok" : ["error", "vencido"].includes(pd.estado) ? "mal" : "espera");
    r.textContent = txt || pd.resultado || (pd.estado === "ok" ? "Listo." : "No se pudo.");
    const p = proyectoVista();
    if (p) actualizarCaja(p);
  }

  function confirmar(texto, boton) {
    const h = $("hoja-push");
    $("push-txt").textContent = texto;
    $("push-ok").textContent = boton;
    return new Promise((resolve) => {
      h.addEventListener("close", () => resolve(h.returnValue === "si"), { once: true });
      h.returnValue = "";
      h.showModal();
      $("push-ok").focus();
    });
  }

  function traducirPedido(e) {
    const m = String((e && e.message) || e || "");
    if (/Failed to fetch|NetworkError/i.test(m)) return "No hay conexión con Supabase. Probá de nuevo en un rato.";
    if (/hub_pedir_git|function .* does not exist|PGRST202/i.test(m)) return "Falta preparar Supabase para los commits (hub/pedidos_git.sql del tablero).";
    return m || "No se pudo mandar el pedido.";
  }

  async function pedirGit(push) {
    const p = proyectoVista();
    if (!p || !p.git || pedidoAbierto() || pcApagada()) return;
    const g = p.git;
    const arch = lista(g.archivos).filter((a) => a && a.ruta);
    const total = num(g.cambios) || arch.length;
    const archivos = total > arch.length ? ["*"] : arch.filter((a) => !a.sensible).map((a) => a.ruta);
    const van = total > arch.length ? total - arch.filter((a) => a.sensible).length : archivos.length;
    const mensaje = $("v-msj").value.trim() || $("v-msj").placeholder;
    if (!archivos.length || !mensaje) return;
    const que = `un commit con ${plural(van, "archivo", "archivos")} ("${mensaje}") en la rama ${g.rama}`;
    if (!(await confirmar(push
      ? `La PC va a hacer ${que} y lo va a subir a origin. No se puede deshacer desde acá.`
      : `La PC va a hacer ${que}. Queda en la PC, sin subir.`, push ? `Commit y push a ${g.rama}` : "Hacer el commit"))) return;
    const pd = { id: null, proyecto: p.id, push: !!push, estado: "enviando", resultado: "" };
    mostrarPedido(pd);
    try {
      pd.id = await fuente.pedirGit({ proyecto: p.id, accion: push ? "commit_push" : "commit", mensaje, archivos, rama: g.rama });
    } catch (e) {
      mostrarPedido(Object.assign(pd, { estado: "error", resultado: traducirPedido(e) }));
      return;
    }
    mostrarPedido(Object.assign(pd, { estado: "pendiente" }));
    $("v-msj").value = "";
    const hasta = Date.now() + 12 * 60 * 1000;   // la PC deja vencer un pedido a los 10 min
    while (pedido === pd && Date.now() < hasta) {
      await new Promise((r) => setTimeout(r, 2500));
      let fila = null;
      try { fila = await fuente.estadoPedido(pd.id); } catch (_) { continue; }
      if (!fila || pedido !== pd) continue;
      if (fila.estado !== pd.estado) mostrarPedido(Object.assign(pd, { estado: fila.estado, resultado: fila.resultado || "" }));
      if (["ok", "error", "vencido"].includes(fila.estado)) {
        toast(fila.estado === "ok" ? "Listo: la PC hizo el commit." : "La PC no pudo hacer el commit.");
        return;
      }
    }
    if (pedido === pd && pedidoAbierto()) mostrarPedido(Object.assign(pd, { estado: "vencido", resultado: "La PC no contestó. Mirá el tablero en la PC." }));
  }

  $("proyectos").addEventListener("click", (e) => {
    if (e.target.closest("a, svg") && !e.target.closest("[data-entrar]")) return;
    if (String(window.getSelection && window.getSelection())) return;
    const el = e.target.closest("[data-entrar], [data-proyecto]");
    if (el) abrirProyecto(el.dataset.entrar || el.dataset.proyecto);
  });
  $("proyectos").addEventListener("keydown", (e) => {
    if ((e.key !== "Enter" && e.key !== " ") || e.target.closest("a, button")) return;
    const el = e.target.closest("[data-proyecto]");
    if (!el) return;
    e.preventDefault();
    abrirProyecto(el.dataset.proyecto);
  });
  $("v-volver").addEventListener("click", () => cerrarProyecto());
  $("v-commit").addEventListener("click", () => pedirGit(false));
  $("v-push").addEventListener("click", () => pedirGit(true));
  window.addEventListener("popstate", desdeEnlace);
  window.addEventListener("hashchange", desdeEnlace);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && vistaId && !document.querySelector("dialog[open]")) cerrarProyecto();
  });

  /* ---------- agregar un proyecto: una carpeta de la lista que publica la PC ---------- */

  // The hub never sends a path: only the key of a folder the PC itself listed.
  let pedidoAgregar = null;
  const hojaAgregar = $("hoja-agregar");

  function candidatosHtml() {
    const cs = lista(datosActuales().candidatos).filter((c) => c && c.clave);
    if (!cs.length) return `<li class="hub-vacio-ag">La PC no encontró carpetas nuevas. Busca repos de git y proyectos de Unity en las carpetas de raices.txt y en tu perfil, cada 10 minutos.</li>`;
    return cs.map((c) => {
      const chips = [];
      if (c.tipo && TIPOS[c.tipo]) chips.push(`<span class="hub-chip tipo t-${esc(c.tipo)}">${TIPOS[c.tipo].uno}</span>`);
      if (c.motor) chips.push(`<span class="hub-chip">${esc(c.motor)}</span>`);
      chips.push(`<span class="hub-chip">${c.git ? "git" : "sin git"}</span>`);
      return `<li class="hub-candidato"><label><input type="radio" name="candidato" value="${esc(c.clave)}" data-id="${esc(c.id || "")}">
        <span><span class="n">${esc(c.nombre)}</span><span class="r" title="${esc(c.ruta)}">${esc(c.ruta)}</span></span>
        <span class="hub-chips">${chips.join("")}</span></label></li>`;
    }).join("");
  }

  function estadoAgregar() {
    const elegido = hojaAgregar.querySelector("input[name=candidato]:checked");
    const ocupado = !!(pedidoAgregar && ["enviando", "pendiente", "en_curso"].includes(pedidoAgregar.estado));
    // Only off while a request runs or the PC is off: without a choice, a click says what is missing.
    $("ag-ok").disabled = ocupado || pcApagada();
    if (elegido && !ocupado && $("ag-res").classList.contains("falta")) { $("ag-res").textContent = ""; $("ag-res").className = "hub-commit-res"; }
    if (pcApagada() && !ocupado) {
      $("ag-res").className = "hub-commit-res mal";
      $("ag-res").textContent = "La PC está apagada: no puede agregar proyectos ahora.";
    }
  }

  function abrirAgregar() {
    if (!ultimo) return;
    if (!pedidoAgregar || !["enviando", "pendiente", "en_curso"].includes(pedidoAgregar.estado)) {
      pedidoAgregar = null;
      $("ag-res").textContent = "";
      $("ag-res").className = "hub-commit-res";
      $("ag-nombre").value = "";
    }
    $("candidatos").innerHTML = candidatosHtml();
    estadoAgregar();
    hojaAgregar.showModal();
  }

  async function agregar() {
    const elegido = hojaAgregar.querySelector("input[name=candidato]:checked");
    if (pcApagada()) return;
    if (!elegido) {
      $("ag-res").className = "hub-commit-res mal falta";
      $("ag-res").textContent = lista(datosActuales().candidatos).length ? "Elegí una carpeta de la lista." : "No hay carpetas para agregar.";
      return;
    }
    const nombre = $("ag-nombre").value.trim();
    const pd = { estado: "enviando" };
    pedidoAgregar = pd;
    const res = $("ag-res");
    const ver = (clase, txt) => { res.className = "hub-commit-res " + clase; res.textContent = txt; estadoAgregar(); };
    ver("espera", "Mandando el pedido…");
    let id;
    try {
      id = await fuente.pedirProyecto(elegido.value, nombre);
    } catch (e) {
      pd.estado = "error";
      ver("mal", traducirPedido(e).replace("commits", "proyectos"));
      return;
    }
    pd.estado = "pendiente";
    ver("espera", "Pedido enviado. Esperando a que la PC lo tome…");
    const hasta = Date.now() + 12 * 60 * 1000;
    while (pedidoAgregar === pd && Date.now() < hasta) {
      await new Promise((r) => setTimeout(r, 2500));
      let fila = null;
      try { fila = await fuente.estadoPedido(id); } catch (_) { continue; }
      if (!fila || pedidoAgregar !== pd) continue;
      if (fila.estado === "en_curso" && pd.estado !== "en_curso") { pd.estado = "en_curso"; ver("espera", "La PC está agregando el proyecto…"); }
      if (["ok", "error", "vencido"].includes(fila.estado)) {
        pd.estado = fila.estado;
        ver(fila.estado === "ok" ? "ok" : "mal", fila.resultado || (fila.estado === "ok" ? "Listo." : "No se pudo."));
        if (fila.estado === "ok") toast("Proyecto agregado. Aparece en unos segundos.");
        return;
      }
    }
    if (pedidoAgregar === pd && pd.estado !== "ok") { pd.estado = "vencido"; ver("mal", "La PC no contestó. Mirá el tablero en la PC."); }
  }

  $("b-agregar").addEventListener("click", abrirAgregar);
  $("ag-ok").addEventListener("click", agregar);
  $("candidatos").addEventListener("change", (e) => {
    const r = e.target.closest("input[name=candidato]");
    if (r && !$("ag-nombre").value.trim()) $("ag-nombre").placeholder = r.dataset.id || "Se toma de la carpeta";
    estadoAgregar();
  });

  // "hace X", el aviso de PC apagada y el indicador en vivo.
  let conectado = false;
  function reloj() {
    if (!ultimo) return;
    const cuando = fecha(ultimo.actualizado) || fecha(ultimo.datos && ultimo.datos.actualizado);
    const edad = cuando ? Date.now() - cuando.getTime() : Infinity;
    const viejo = edad > num(CONFIG.staleSeconds) * 1000;
    const extra = [];
    if (cuando) extra.push(`Actualizado ${haceTexto(edad)} · ${cuando.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}`);
    else extra.push("Sin fecha de actualización");
    const d = ultimo.datos || {};
    if (d.diarios != null) extra.push(plural(num(d.diarios), "diario", "diarios"));
    if (d.unity) extra.push("Unity abierto");
    $("bajada").textContent = extra.join(" · ");
    $("alerta").hidden = !viejo;
    if (viejo) {
      $("alerta-txt").textContent = cuando
        ? ` El tablero dejó de publicar: el último dato es de ${haceTexto(edad)}. Lo que ves es el último estado conocido.`
        : " Todavía no llegó ningún dato del tablero.";
    }
    body.classList.toggle("hub-viejo", viejo);
    const vivo = $("vivo");
    vivo.dataset.estado = viejo ? "apagada" : conectado ? "vivo" : "lectura";
    $("vivo-txt").textContent = viejo ? "PC apagada" : conectado ? "En vivo" : "Actualizando";
  }

  /* ---------- filtros ---------- */

  $("tipos").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-tipo]");
    if (!b || !ultimo) return;
    filtroTipo = b.dataset.tipo;
    pintar(ultimo);
  });

  /* ---------- datos: Supabase o demo ---------- */

  const fuente = DEMO ? demoFuente() : CONFIGURED ? supabaseFuente() : null;   // demo primero: ?demo gana

  function cargarScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src; s.async = true; s.crossOrigin = "anonymous";
      s.onload = resolve; s.onerror = () => reject(new Error("No se pudo cargar " + src));
      document.head.appendChild(s);
    });
  }

  function supabaseFuente() {
    let cliente = null, canal = null;
    async function cliente_() {
      if (cliente) return cliente;
      if (!window.supabase || !window.supabase.createClient) await cargarScript(SUPABASE_JS);
      cliente = window.supabase.createClient(CONFIG.supabaseUrl.replace(/\/+$/, ""), CONFIG.supabaseAnonKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" },
      });
      return cliente;
    }
    return {
      async sesion() {
        const c = await cliente_();
        const { data, error } = await c.auth.getSession();
        if (error) throw error;
        return data.session;
      },
      async alCambiar(fn) {
        const c = await cliente_();
        c.auth.onAuthStateChange((evento, sesion) => fn(evento, sesion));
      },
      async entrar(email, password) {
        const c = await cliente_();
        const { data, error } = await c.auth.signInWithPassword({ email, password });
        if (error) throw error;
        return data.session;
      },
      async github() {
        const c = await cliente_();
        const { error } = await c.auth.signInWithOAuth({
          provider: "github",
          options: { redirectTo: location.origin + location.pathname },
        });
        if (error) throw error;
      },
      async salir() { const c = await cliente_(); await c.auth.signOut(); },
      async leer() {
        const c = await cliente_();
        const { data, error } = await c.from(CONFIG.table).select("datos, actualizado").eq("id", CONFIG.row).maybeSingle();
        if (error) throw error;
        return data;   // null: la fila no existe o RLS no deja verla
      },
      async leerAvisos() {
        const c = await cliente_();
        const { data, error } = await c.from("hub_avisos")
          .select("agente, nombre, origen, estado, tarea, proyecto, rama, actualizado");
        return error ? [] : (data || []);   // sin la tabla, el hub sigue igual
      },
      // Commit / commit y push: lo deja como pedido; solo los correos de hub_git_permitidos pueden.
      async pedirGit(p) {
        const c = await cliente_();
        const { data, error } = await c.rpc("hub_pedir_git", {
          p_proyecto: p.proyecto, p_accion: p.accion, p_mensaje: p.mensaje, p_archivos: p.archivos, p_rama: p.rama || "",
        });
        if (error) throw error;
        return data;
      },
      async pedirProyecto(clave, nombre) {
        const c = await cliente_();
        const { data, error } = await c.rpc("hub_pedir_proyecto", { p_clave: clave, p_nombre: nombre || "" });
        if (error) throw error;
        return data;
      },
      async estadoPedido(id) {
        const c = await cliente_();
        const { data, error } = await c.from("hub_pedidos").select("estado, resultado, hash").eq("id", id).maybeSingle();
        if (error) throw error;
        return data;
      },
      async escuchar(fn, alAviso) {
        const c = await cliente_();
        if (canal) c.removeChannel(canal);
        canal = c.channel("hub-" + CONFIG.row)
          .on("postgres_changes", { event: "*", schema: "public", table: CONFIG.table, filter: `id=eq.${CONFIG.row}` },
            (cambio) => { if (cambio.new && cambio.new.datos) fn(cambio.new); })
          .on("postgres_changes", { event: "*", schema: "public", table: "hub_avisos" }, () => { if (alAviso) alAviso(); })
          .subscribe((estado) => { conectado = estado === "SUBSCRIBED"; reloj(); });
      },
      async dejar() { if (canal && cliente) { await cliente.removeChannel(canal); canal = null; conectado = false; } },
    };
  }

  // Modo demo: solo en localhost y sin configuración. Cualquier correo y contraseña entran.
  function demoFuente() {
    const CLAVE = "mecu-hub-demo";
    const apagada = /[?&]demo=apagada\b/.test(location.search);
    let timer = 0, sesion = null;
    const pedidosDemo = new Map();
    try { sesion = JSON.parse(sessionStorage.getItem(CLAVE) || "null"); } catch (_) {}
    let avisar = () => {};
    async function json() {
      const r = await fetch("../../tests/fixtures/hub-demo.json", { cache: "no-store" });
      if (!r.ok) throw new Error("No se encontró tests/fixtures/hub-demo.json");
      const datos = await r.json();
      const actualizado = new Date(Date.now() - (apagada ? 14 * 60 : 6) * 1000).toISOString();
      return { datos, actualizado };
    }
    const guardar = (s) => { sesion = s; try { s ? sessionStorage.setItem(CLAVE, JSON.stringify(s)) : sessionStorage.removeItem(CLAVE); } catch (_) {} };
    return {
      demo: true,
      async sesion() { return sesion; },
      async alCambiar(fn) { avisar = fn; },
      async entrar(email, password) {
        if (!email || !password) throw new Error("Escribí un correo y una contraseña (en modo demo sirve cualquiera).");
        guardar({ user: { email } });
        return sesion;
      },
      async github() { guardar({ user: { email: "github@demo.local", user_metadata: { user_name: "demo" } } }); avisar("SIGNED_IN", sesion); },
      async salir() { guardar(null); avisar("SIGNED_OUT", null); },
      leer: json,
      async leerAvisos() {
        const r = await fetch("../../tests/fixtures/hub-avisos-demo.json", { cache: "no-store" });
        if (!r.ok) return [];
        // Times in the sample are "seconds ago", so the demo always looks current.
        return (await r.json()).map((a) => Object.assign({}, a, { actualizado: new Date(Date.now() - num(a.haceSegundos) * 1000).toISOString() }));
      },
      // A pretend PC: takes the request after a moment and answers like the board does.
      async pedirGit(p) {
        if (!p.archivos || !p.archivos.length) throw new Error("La lista de archivos no es válida.");
        const id = pedidosDemo.size + 1;
        pedidosDemo.set(id, { p, desde: Date.now() });
        return id;
      },
      async pedirProyecto(clave, nombre) {
        const id = pedidosDemo.size + 1;
        pedidosDemo.set(id, { p: { accion: "agregar", clave, nombre }, desde: Date.now() });
        return id;
      },
      async estadoPedido(id) {
        const d = pedidosDemo.get(id);
        if (!d) return null;
        const t = Date.now() - d.desde;
        if (t < 1500) return { estado: "pendiente" };
        if (t < 3000) return { estado: "en_curso" };
        if (d.p.accion === "agregar") return { estado: "ok", resultado: `Listo: ${d.p.nombre || d.p.clave} está en el tablero.` };
        const n = d.p.archivos.length;
        const archivos = n === 1 ? "1 archivo" : `${n} archivos`;
        return d.p.accion === "commit_push"
          ? { estado: "ok", hash: "d3m0f1x", resultado: `Commit d3m0f1x subido a origin/${d.p.rama} (${archivos}).` }
          : { estado: "ok", hash: "d3m0f1x", resultado: `Commit d3m0f1x en ${d.p.rama} con ${archivos}.` };
      },
      async escuchar(fn) {
        conectado = !apagada;
        clearInterval(timer);
        if (!apagada) timer = setInterval(async () => fn(await json()), 10000);   // simula el tiempo real
      },
      async dejar() { clearInterval(timer); conectado = false; },
    };
  }

  /* ---------- flujo ---------- */

  let pollTimer = 0, tickTimer = 0;

  async function leerYPintar() {
    try {
      const [fila, nuevos] = await Promise.all([fuente.leer(), fuente.leerAvisos ? fuente.leerAvisos().catch(() => avisos) : []]);
      if (!fila) { mostrarSinAcceso(); return false; }
      avisos = nuevos;
      pintar(fila);
      if (body.dataset.view !== "tablero") mostrar("tablero");
      return true;
    } catch (e) {
      // Un token vencido o RLS que no deja: el error de PostgREST no siempre es claro.
      if (/JWT|401|403|permission|row-level/i.test(String(e && (e.message || e.code)))) { mostrarSinAcceso(); return false; }
      if (ultimo) { conectado = false; reloj(); toast("No se pudo actualizar. Reintento en 30 s."); return true; }
      throw e;
    }
  }

  let correo = "";
  function mostrarSinAcceso() {
    $("sin-acceso-txt").textContent = correo
      ? `Entraste como ${correo}, pero ese correo todavía no está en el equipo. Pedile a Mateo que lo sume.`
      : "Pedile a Mateo que sume tu correo al equipo.";
    mostrar("sin-acceso");
    detener();
  }

  function detener() {
    clearInterval(pollTimer); clearInterval(tickTimer);
    if (fuente) fuente.dejar();
  }

  // Supabase avisa SIGNED_IN mientras el formulario todavía espera: las dos llamadas comparten una.
  let enCurso = null;
  function adentro(sesion) {
    if (!enCurso) enCurso = entrarAlTablero(sesion).finally(() => { enCurso = null; });
    return enCurso;
  }

  async function entrarAlTablero(sesion) {
    const u = (sesion && sesion.user) || {};
    correo = u.email || (u.user_metadata && u.user_metadata.user_name) || "";
    $("usuario").textContent = correo;
    mostrar("cargando");
    try {
      const ok = await leerYPintar();
      if (!ok) return;
      desdeEnlace();   // a link to #proyecto=id opens that project
      await fuente.escuchar((fila) => { pintar(fila); }, async () => {
        // A cloud agent reported: re-read only the avisos and repaint with the last board state.
        try { avisos = await fuente.leerAvisos(); if (ultimo) pintar(ultimo); } catch (_) {}
      });
      clearInterval(pollTimer); clearInterval(tickTimer);
      pollTimer = setInterval(() => { if (!document.hidden) leerYPintar(); }, POLL_MS);
      tickTimer = setInterval(reloj, TICK_MS);
      reloj();
    } catch (e) {
      mostrar("login");
      error(String((e && e.message) || e));
    }
  }

  function afuera() {
    cerrarProyecto(true);
    detener();
    ultimo = null;
    correo = "";
    $("usuario").textContent = "";
    mostrar("login");
  }

  function error(txt) { $("login-error").textContent = txt || ""; }

  function traducir(e) {
    const m = String((e && e.message) || e || "");
    if (/Invalid login credentials/i.test(m)) return "El correo o la contraseña no coinciden.";
    if (/Email not confirmed/i.test(m)) return "Confirmá tu correo con el mail que te mandó Supabase y volvé a entrar.";
    if (/provider is not enabled|Unsupported provider/i.test(m)) return "El login con GitHub todavía no está habilitado en Supabase.";
    if (/Failed to fetch|NetworkError|No se pudo cargar/i.test(m)) return "No hay conexión con Supabase. Probá de nuevo en un rato.";
    if (/rate limit/i.test(m)) return "Demasiados intentos. Esperá un minuto.";
    return m || "No se pudo entrar.";
  }

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    error("");
    const email = $("login-email").value.trim();
    const pass = $("login-pass").value;
    if (!email || !pass) { error("Escribí tu correo y tu contraseña."); return; }
    const boton = $("login-btn");
    boton.disabled = true; boton.textContent = "Entrando…";
    try {
      const sesion = await fuente.entrar(email, pass);
      $("login-pass").value = "";
      await adentro(sesion);
    } catch (err) {
      error(traducir(err));
    } finally {
      boton.disabled = false; boton.textContent = "Entrar";
    }
  });

  $("login-github").addEventListener("click", async () => {
    error("");
    try { await fuente.github(); } catch (err) { error(traducir(err)); }
  });

  async function salir() {
    try { await fuente.salir(); } catch (_) {}
    afuera();
  }
  $("salir").addEventListener("click", salir);
  document.querySelectorAll("[data-salir]").forEach((b) => b.addEventListener("click", salir));
  document.addEventListener("visibilitychange", () => { if (!document.hidden && ultimo) leerYPintar(); });

  async function iniciar() {
    if (!fuente) { mostrar("sin-config"); return; }
    $("demo-badge").hidden = !fuente.demo;
    // Error que GitHub o Supabase devuelven en la URL al volver del login.
    const params = new URLSearchParams(location.search + "&" + location.hash.replace(/^#/, ""));
    const errUrl = params.get("error_description");
    try {
      await fuente.alCambiar((evento, sesion) => {
        if (evento === "SIGNED_OUT") afuera();
        else if (evento === "SIGNED_IN" && sesion && body.dataset.view === "login") adentro(sesion);
      });
      const sesion = await fuente.sesion();
      if (/[?&#](code|access_token|error)=/.test(location.href)) history.replaceState(null, "", location.pathname + (fuente.demo ? location.search : ""));
      if (sesion) await adentro(sesion);
      else { mostrar("login"); if (errUrl) error(traducir(errUrl)); }
    } catch (e) {
      mostrar("login");
      error(traducir(e));
    }
  }

  window.MECUHub = { tipoDe, lista, dinero, claveAgente, msDeHace };   // para las pruebas
  iniciar();
})();
