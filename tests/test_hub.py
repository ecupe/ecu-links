"""Checks for the private hub (mecu-interactive/hub/).

- Demo mode (localhost, no Supabase configured): login, every section, project types,
  PowerShell-style {value: [...]} arrays, the "PC is off" warning, sign out, theme, mobile.
- The real Supabase path, with Supabase's HTTP API faked by Playwright routes: password login,
  reading hub_estado, a user without access, a wrong password. Needs the supabase-js script from
  the CDN, so it is skipped when there is no internet.
- The published site with placeholders says the hub is not configured.

Run with: py -m unittest discover -s tests -v   (needs playwright, see test_i18n.py).
"""
import base64
from functools import partial
from http.server import ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import sys
from threading import Thread
import time
import unittest
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
from test_i18n import QuietRangeHandler

HUB = "mecu-interactive/hub/"
FIXTURE = json.loads((ROOT / "tests" / "fixtures" / "hub-demo.json").read_text(encoding="utf-8"))
SITE = "https://mateoamendano.test/"          # stands in for the published site
SUPABASE = "https://hubtest.supabase.co"
SUPABASE_JS = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js"


def online():
    try:
        urllib.request.urlopen(SUPABASE_JS, timeout=8).close()
        return True
    except Exception:
        return False


class HubTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietRangeHandler, directory=str(ROOT)))
        cls.thread = Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.url = f"http://127.0.0.1:{cls.server.server_port}/"
        cls.playwright = sync_playwright().start()
        candidates = [
            os.environ.get("BROWSER_EXECUTABLE", ""),
            "C:/Program Files/Google/Chrome/Application/chrome.exe",
            "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
        ]
        executable = next((p for p in candidates if p and Path(p).is_file()), None)
        cls.browser = cls.playwright.chromium.launch(executable_path=executable, headless=True)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def setUp(self):
        self.contexts = []

    def tearDown(self):
        for context in self.contexts:
            context.unroute_all(behavior="ignoreErrors")
            context.close()

    def context(self, **options):
        options.setdefault("locale", "es-AR")
        options.setdefault("viewport", {"width": 1280, "height": 900})
        context = self.browser.new_context(**options)
        self.contexts.append(context)
        return context

    def page(self, context, url):
        page = context.new_page()
        page.errors = []
        page.on("pageerror", lambda e: page.errors.append(str(e)))
        page.goto(url)
        page.wait_for_function("document.body.dataset.view !== 'cargando'")
        return page

    def login(self, page, email="demo@mecu.test", password="demo-local"):
        page.fill("#login-email", email)
        page.fill("#login-pass", password)
        page.click("#login-btn")

    # ───────── demo mode ─────────
    def test_demo_login_and_every_section(self):
        page = self.page(self.context(), self.url + HUB + "?demo")
        self.assertEqual(page.evaluate("document.body.dataset.view"), "login")
        self.assertTrue(page.is_visible("#demo-badge"))
        self.assertEqual(page.get_attribute("meta[name=robots]", "content"), "noindex,nofollow,noarchive")
        self.login(page)
        page.wait_for_function("document.body.dataset.view === 'tablero'")
        self.assertEqual(page.text_content("#titular"), "5 agentes trabajando.")   # 4 from the board + 1 cloud agent
        self.assertTrue(page.is_hidden("#alerta"))
        self.assertEqual(page.locator(".hub-metrica").count(), 7)
        self.assertEqual(page.locator(".hub-metrica.c-trabajando b").text_content(), "5")
        self.assertIn("US$ 7,84", page.text_content("#metricas"))
        # Ahora: everyone who is not waiting, busiest first.
        estados = page.eval_on_selector_all(".hub-agente .hub-estado", "els => els.map(e => e.textContent)")
        self.assertEqual(len(estados), 10)
        # A session found outside any project says which tool and which folder.
        self.assertIn("Líder técnico · 3 sesiones", page.locator(".hub-agente", has_text="Rediseña el sitio").text_content())
        # A session under its (active) agent is not repeated in "Ahora", but is listed in Equipo.
        self.assertEqual(page.locator(".hub-agente", has_text="Sesión de Claude Desktop").count(), 0)
        self.assertEqual(page.locator(".hub-fila.sub", has_text="Sesión de Claude Desktop").count(), 1)
        suelta = page.locator(".hub-agente", has_text="Ordena las fotos")
        self.assertIn("Claude Code", suelta.text_content())
        self.assertIn("scripts-varios", suelta.text_content())
        self.assertTrue(estados[0].startswith("Trabajando"))
        # Projects grouped by type: given by the board, or deduced from the name.
        grupos = page.eval_on_selector_all(".hub-grupo-tipo", "els => els.map(e => e.dataset.grupo)")
        self.assertEqual(grupos, ["juego", "web", "plugin", "herramienta"])
        juegos = page.eval_on_selector_all("[data-grupo=juego] .hub-proyecto", "els => els.map(e => e.dataset.proyecto)")
        self.assertEqual(juegos, ["Wanderbud", "ARI3D"])      # ARI3D: no "tipo", but it has game diaries
        self.assertEqual(page.eval_on_selector_all("[data-grupo=web] .hub-proyecto", "els => els.map(e => e.dataset.proyecto)"),
                         ["ecu-links"])
        self.assertIn("·?", page.locator(".hub-proyecto[data-proyecto=ARI3D] .hub-chip.tipo").text_content())
        self.assertNotIn("·?", page.locator(".hub-proyecto[data-proyecto=Wanderbud] .hub-chip.tipo").text_content())
        # {value: [...]} arrays from PowerShell 5.1 are read like plain arrays.
        ari = page.locator(".hub-proyecto[data-proyecto=ARI3D]")
        self.assertEqual(ari.locator(".hub-git li").count(), 2)          # one agent branch + one commit
        self.assertIn("1/2 hechas", ari.locator(".hub-tareas h4").text_content())
        self.assertEqual(ari.locator("h3").text_content(), "ARI 3D")      # "nombre" wins over the id
        self.assertIn("ARI 3D", page.text_content("#pendientes"))
        self.assertIn("ARI 3D", page.locator(".hub-agente", has_text="Terminó el shader del agua").text_content())
        self.assertIn("Probar la reconexión", page.text_content("#pendientes"))
        # Pendientes.md of the vault: open ones only, under "General".
        self.assertIn("Elegir el nombre final del estudio en Steam", page.text_content("#pendientes"))
        self.assertNotIn("Renovar el dominio", page.text_content("#pendientes"))
        self.assertIn("General", page.locator("#pendientes li", has_text="Steam").text_content())
        # The Obsidian vault card, and the note map of a project's Docs folder.
        self.assertTrue(page.is_visible("#obsidian-sec"))
        self.assertIn("58", page.text_content("#obsidian .hub-obs-cifras"))
        self.assertEqual(page.locator("#obsidian .hub-obs-recientes li").count(), 2)
        self.assertTrue(page.locator("#obsidian a.hub-obs-abrir").get_attribute("href").startswith("obsidian://"))
        wander = page.locator(".hub-proyecto[data-proyecto=Wanderbud]")
        self.assertIn("9 notas · 8 enlaces", wander.locator(".hub-notas h4").text_content())
        self.assertEqual(wander.locator(".hub-mapa circle").count(), 8)
        self.assertEqual(wander.locator(".hub-mapa line").count(), 8)
        self.assertIn("Se dibujan las 8", wander.text_content())
        # Filter by type.
        page.click("#tipos button[data-tipo=plugin]")
        self.assertEqual(page.eval_on_selector_all(".hub-proyecto", "els => els.map(e => e.dataset.proyecto)"), ["mecu-blender-addon"])
        page.click("#tipos button[data-tipo=todos]")
        self.assertEqual(page.locator(".hub-proyecto").count(), 5)
        # Spend and team.
        self.assertEqual(page.locator("#gasto .hub-barras").count(), 2)
        self.assertEqual(page.eval_on_selector_all("#equipo .hub-grupo-t", "els => els.map(e => e.firstChild.textContent)"),
                         ["Sesiones detectadas", "AGENTES API", "Claude", "Codex", "Gemini", "Bots de Grok"])
        # Agents that report from outside the PC: tool, task, and a stale "trabajando" turns into ¿colgado?.
        api = page.locator(".hub-grupo", has_text="AGENTES API")
        self.assertIn("API · Grok", page.locator(".hub-agente", has_text="Genera ideas de misiones").text_content())
        self.assertIn("1 activa", api.locator(".hub-grupo-t").text_content())
        self.assertEqual(api.locator(".hub-fila.c-colgado").count(), 1)
        # Grok reported from the PC 5 min ago and from the cloud 40 s ago: one row, the newest.
        self.assertEqual(api.locator(".hub-fila").count(), 2)
        self.assertNotIn("Aviso viejo desde la PC", page.text_content("#equipo"))
        self.assertIn("1 activa · 1 en espera · 1 cerrada hace poco", page.text_content(".hub-grupo-sesiones .hub-grupo-t"))
        self.assertEqual(page.locator(".hub-fila").count(), len(FIXTURE["filas"]) + 2 - 1)   # + 2 cloud agents - Grok reported twice
        self.assertEqual(page.errors, [])
        # The session survives a reload, and signing out goes back to the login.
        page.reload()
        page.wait_for_function("document.body.dataset.view === 'tablero'")
        page.click("#salir")
        page.wait_for_function("document.body.dataset.view === 'login'")
        page.reload()
        page.wait_for_function("document.body.dataset.view === 'login'")

    def test_model_and_effort_of_each_agent(self):
        page = self.page(self.context(), self.url + HUB + "?demo")
        self.login(page)
        page.wait_for_function("document.body.dataset.view === 'tablero'")
        lider = page.locator(".hub-agente", has_text="Rediseña el sitio estilo Apple")
        self.assertEqual(lider.locator(".hub-chip.modelo").text_content(), "Opus 5.5 · effort alto")
        codex = page.locator(".hub-agente", has_text="Ajusta la cámara")
        self.assertEqual(codex.locator(".hub-chip.modelo").text_content(), "GPT-6.1 Sol · effort muy alto")
        # In the team list, under the role; agents without one show nothing.
        fila = page.locator(".hub-fila", has_text="Líder técnico")
        self.assertEqual(fila.locator(".hub-modelo").text_content(), "Opus 5.5 · effort alto")
        self.assertEqual(page.locator(".hub-fila", has_text="Grok nube").locator(".hub-modelo").count(), 0)
        self.assertEqual(page.errors, [])

    def test_project_view_and_commit_request_in_demo(self):
        page = self.page(self.context(), self.url + HUB + "?demo")
        self.login(page)
        page.wait_for_function("document.body.dataset.view === 'tablero'")
        page.click(".hub-proyecto[data-proyecto=Wanderbud] [data-entrar]")
        self.assertTrue(page.evaluate("document.body.classList.contains('hub-en-proyecto')"))
        self.assertTrue(page.evaluate("location.hash === '#proyecto=Wanderbud'"))
        self.assertTrue(page.is_hidden("#proyectos"))
        self.assertTrue(page.is_visible("#vista"))
        self.assertEqual(page.text_content("#v-nombre"), "Wanderbud")
        # Every uncommitted file with its lines; the .env is listed but never goes.
        self.assertEqual(page.locator(".hub-archivo").count(), 4)
        self.assertEqual(page.locator(".hub-archivo.sensible").count(), 1)
        self.assertIn("+42", page.locator(".hub-archivo", has_text="Movimiento.cs").text_content())
        self.assertIn("binario", page.locator(".hub-archivo", has_text="portada.png").text_content())
        self.assertIn("Van 3 archivos", page.text_content("#v-aviso"))
        self.assertEqual(page.text_content("#v-push"), "Commit y push a main")
        self.assertIn("Cambios en 3 archivos", page.get_attribute("#v-msj", "placeholder"))
        # The latest commits and branches, bigger, on the side.
        self.assertEqual(page.locator("#v-lado .hub-git li").count(), 4)
        # Cancelling the confirmation sends nothing.
        page.click("#v-push")
        self.assertTrue(page.is_visible("#hoja-push"))
        self.assertIn("subir a origin", page.text_content("#push-txt"))
        page.click("#hoja-push button[value=no]")
        self.assertEqual(page.text_content("#v-res"), "")
        # Confirmed: the request goes, the (pretend) PC takes it and answers.
        page.fill("#v-msj", "Movimiento y menú de pausa")
        page.click("#v-push")
        page.click("#push-ok")
        page.wait_for_function("document.getElementById('v-res').textContent.includes('Esperando')")
        self.assertTrue(page.is_disabled("#v-push"))
        page.wait_for_function("document.getElementById('v-res').classList.contains('ok')", timeout=15000)
        self.assertIn("subido a origin/main (3 archivos)", page.text_content("#v-res"))
        self.assertEqual(page.input_value("#v-msj"), "")
        # Back to the board, and a link opens a project directly.
        page.click("#v-volver")
        self.assertTrue(page.is_visible("#proyectos"))
        self.assertEqual(page.evaluate("location.hash"), "")
        page.goto(self.url + HUB + "?demo#proyecto=ARI3D")
        page.wait_for_function("document.body.classList.contains('hub-en-proyecto')")
        self.assertIn("Todo commiteado", page.text_content("#v-cambios"))
        self.assertTrue(page.is_hidden("#v-caja"))
        page.keyboard.press("Escape")
        self.assertTrue(page.is_visible("#proyectos"))
        self.assertEqual(page.errors, [])

    def test_add_a_project_from_the_pc_list_in_demo(self):
        page = self.page(self.context(), self.url + HUB + "?demo")
        self.login(page)
        page.wait_for_function("document.body.dataset.view === 'tablero'")
        page.click("#b-agregar")
        self.assertTrue(page.is_visible("#hoja-agregar"))
        self.assertEqual(page.locator(".hub-candidato").count(), 3)
        self.assertIn("Unity", page.locator(".hub-candidato", has_text="Rescoldo").text_content())
        self.assertIn("sin git", page.locator(".hub-candidato", has_text="Dead Channel").text_content())
        # Nothing chosen yet: the button says what is missing instead of doing nothing.
        page.click("#ag-ok")
        self.assertEqual(page.text_content("#ag-res"), "Elegí una carpeta de la lista.")
        page.click(".hub-candidato:has-text('Rescoldo') label")
        self.assertEqual(page.text_content("#ag-res"), "")
        self.assertEqual(page.get_attribute("#ag-nombre", "placeholder"), "rescoldo")
        page.fill("#ag-nombre", "Rescoldo")
        page.click("#ag-ok")
        page.wait_for_function("document.getElementById('ag-res').classList.contains('ok')", timeout=15000)
        self.assertIn("Rescoldo está en el tablero", page.text_content("#ag-res"))
        page.click("#ag-cerrar")
        self.assertTrue(page.is_hidden("#hoja-agregar"))
        self.assertEqual(page.errors, [])

    def test_project_view_buttons_off_when_the_pc_is_off(self):
        page = self.page(self.context(), self.url + HUB + "?demo=apagada#proyecto=Wanderbud")
        self.login(page)
        page.wait_for_function("document.body.classList.contains('hub-en-proyecto')")
        self.assertTrue(page.is_disabled("#v-commit"))
        self.assertTrue(page.is_disabled("#v-push"))
        self.assertIn("La PC está apagada", page.text_content("#v-aviso"))

    def test_project_type_detection(self):
        page = self.page(self.context(), self.url + HUB + "?demo")
        cases = {
            json.dumps({"id": "x", "tipo": "Plugin"}): "plugin",
            json.dumps({"id": "x", "tipo": "game"}): "juego",
            json.dumps({"id": "Wanderbud", "unity": True}): "juego",
            json.dumps({"id": "ecu-links", "git": {"remoto": "https://github.com/ecupe/ecu-links"}}): "web",
            json.dumps({"id": "mateoamendano.com"}): "web",
            json.dumps({"id": "blender-addon"}): "plugin",
            json.dumps({"id": "ecu-mobile-app"}): "app",
            json.dumps({"id": "equipo-ia-mecu"}): "herramienta",
            json.dumps({"id": "ARI3D", "diarios": 2}): "juego",
            json.dumps({"id": "ARI3D", "diarios": 2, "git": {"remoto": "https://github.com/ecupe/ARI3D.git"}}): "juego",
            json.dumps({"id": "misterio"}): "otro",
        }
        for project, expected in cases.items():
            with self.subTest(project=project):
                self.assertEqual(page.evaluate(f"MECUHub.tipoDe({project}).tipo"), expected)
        self.assertEqual(page.evaluate("MECUHub.lista({value: [1, 2]})"), [1, 2])
        self.assertEqual(page.evaluate("MECUHub.lista(null)"), [])
        self.assertEqual(page.evaluate("MECUHub.lista({hash: 'a'})"), [{"hash": "a"}])
        # Same key as the board's "api-<clave>" rows.
        self.assertEqual(page.evaluate("MECUHub.claveAgente('Bot Ventas')"), "botventas")
        self.assertEqual(page.evaluate("MECUHub.claveAgente('Pequeño Búho-ü 2')"), "pequenobuhou2")
        self.assertEqual(page.evaluate("MECUHub.msDeHace('hace 3 min')"), 180000)
        self.assertIsNone(page.evaluate("MECUHub.msDeHace('')"))

    def test_pc_off_warning(self):
        page = self.page(self.context(), self.url + HUB + "?demo=apagada")
        self.login(page)
        page.wait_for_function("document.body.dataset.view === 'tablero'")
        self.assertTrue(page.is_visible("#alerta"))
        self.assertIn("hace 14 min", page.text_content("#alerta"))
        self.assertEqual(page.text_content("#vivo-txt"), "PC apagada")

    def test_theme_and_mobile_layout(self):
        for width in (320, 375, 768, 1280):
            with self.subTest(width=width):
                page = self.page(self.context(viewport={"width": width, "height": 800}), self.url + HUB + "?demo")
                self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth"), width)
                self.login(page)
                page.wait_for_function("document.body.dataset.view === 'tablero'")
                self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth"), width)
                page.click("#theme-toggle")
                self.assertEqual(page.get_attribute("html", "data-theme"), "light")
                self.assertEqual(page.evaluate("localStorage.getItem('ecu-theme')"), "light")
                self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth"), width)

    def test_hub_stays_out_of_the_sitemap_and_studio_links_to_it(self):
        self.assertNotIn("/hub/", (ROOT / "sitemap.xml").read_text(encoding="utf-8"))
        for path, hub in (("mecu-interactive/index.html", "hub/"), ("mecu-interactive/games/tiendita-simulator/index.html", "../../hub/")):
            html = (ROOT / path).read_text(encoding="utf-8")
            self.assertIn('class="dev-access"', html)
            self.assertIn('rel="nofollow"', html)
            # In plain sight: a pill in the top bar and a lock button that stays there on phones.
            self.assertIn(f'class="nav-link nav-out nav-pill nav-hub" href="{hub}"', html)
            self.assertIn('class="icon-button hub-quick"', html)
        studio = (ROOT / "mecu-interactive" / "index.html").read_text(encoding="utf-8")
        self.assertIn('class="btn s-hub-btn" href="hub/"', studio)       # the team card on the studio home
        self.assertNotIn("dev-access", (ROOT / "index.html").read_text(encoding="utf-8"))
        for code in ("en", "es", "pt", "fr", "de", "it", "ar"):
            messages = json.loads((ROOT / "locales" / f"{code}.json").read_text(encoding="utf-8-sig"))["messages"]
            self.assertTrue(messages.get("studio.devAccess"), code)
        # The hub's own files carry a version, so a new page never runs a cached old hub.js.
        hub_html = (ROOT / HUB / "index.html").read_text(encoding="utf-8")
        for asset in ("assets/css/hub.css?v=", "assets/js/hub-config.js?v=", "assets/js/hub.js?v="):
            self.assertIn(asset, hub_html)
        config = (ROOT / "assets" / "js" / "hub-config.js").read_text(encoding="utf-8")
        self.assertNotIn("service_role", config.split("NUNCA")[0])   # only the warning mentions it
        # Only a public key may ever be here: never a secret key or a service_role JWT.
        self.assertNotIn("sb_secret_", config)
        for token in re.findall(r"eyJ[\w-]+\.([\w-]+)\.", config):
            payload = json.loads(base64.urlsafe_b64decode(token + "=" * (-len(token) % 4)))
            self.assertNotEqual(payload.get("role"), "service_role")

    # ───────── the published site ─────────
    def serve_as_site(self, context, config=None):
        """Answer SITE from the repository, optionally with another hub-config.js."""
        def handler(route):
            path = route.request.url[len(SITE):].split("?")[0].split("#")[0]
            if path.endswith("/") or not path:
                path += "index.html"
            if config is not None and path == "assets/js/hub-config.js":
                route.fulfill(status=200, content_type="application/javascript", body=config)
                return
            file = ROOT / path
            if not file.is_file():
                route.fulfill(status=404, body="not found")
                return
            route.fulfill(status=200, content_type=mimetypes.guess_type(file.name)[0] or "application/octet-stream",
                          body=file.read_bytes())
        context.route(SITE + "**", handler)

    def test_published_site_without_config_says_so(self):
        context = self.context()
        self.serve_as_site(context, config=(
            "window.MECU_HUB_CONFIG = {supabaseUrl: 'PEGAR_URL_DE_SUPABASE', supabaseAnonKey: 'PEGAR_ANON_KEY'};"))
        page = self.page(context, SITE + HUB)
        self.assertEqual(page.evaluate("document.body.dataset.view"), "sin-config")
        self.assertIn("hub-config.js", page.text_content("[data-panel=sin-config]"))
        self.assertEqual(page.errors, [])

    def fake_supabase(self, context, rows):
        """Supabase's REST and Auth endpoints, as supabase-js calls them."""
        calls = []
        user = {"id": "11111111-1111-1111-1111-111111111111", "aud": "authenticated", "role": "authenticated",
                "email": "dev@mecu.test", "app_metadata": {"provider": "email"}, "user_metadata": {},
                "created_at": "2026-12-01T00:00:00Z"}
        cors = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*",
                "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS"}

        def handler(route):
            request = route.request
            if request.method == "OPTIONS":
                route.fulfill(status=204, headers=cors)
                return
            url = request.url
            calls.append(url)
            if "/auth/v1/token" in url:
                body = json.loads(request.post_data or "{}")
                if body.get("password") != "correcta":
                    route.fulfill(status=400, headers=cors, content_type="application/json",
                                  body=json.dumps({"error": "invalid_grant", "error_description": "Invalid login credentials",
                                                   "code": "invalid_credentials", "msg": "Invalid login credentials"}))
                    return
                now = int(time.time())
                route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps({
                    "access_token": "header.eyJzdWIiOiIxIn0.sig", "token_type": "bearer", "expires_in": 3600,
                    "expires_at": now + 3600, "refresh_token": "refresh", "user": user}))
            elif "/auth/v1/user" in url:
                route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps(user))
            elif "/auth/v1/logout" in url:
                route.fulfill(status=204, headers=cors)
            elif "/rest/v1/rpc/hub_pedir_proyecto" in url:
                calls.append("rpc-proyecto " + (request.post_data or ""))
                route.fulfill(status=200, headers=cors, content_type="application/json", body="8")
            elif "/rest/v1/rpc/hub_pedir_git" in url:
                calls.append("rpc " + (request.post_data or ""))
                route.fulfill(status=200, headers=cors, content_type="application/json", body="7")
            elif "/rest/v1/hub_pedidos" in url:
                route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps(
                    {"estado": "ok", "resultado": "Commit abc1234 en main con 3 archivos.", "hash": "abc1234"}))
            elif "/rest/v1/hub_estado" in url:
                accept = request.headers.get("accept", "")
                if "vnd.pgrst.object" in accept:
                    if rows:
                        route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps(rows[0]))
                    else:
                        route.fulfill(status=406, headers=cors, content_type="application/json", body=json.dumps(
                            {"code": "PGRST116", "message": "JSON object requested, multiple (or no) rows returned",
                             "details": "The result contains 0 rows", "hint": None}))
                else:
                    route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps(rows))
            else:
                route.fulfill(status=404, headers=cors, body="{}")
        context.route(SUPABASE + "/**", handler)
        return calls

    def supabase_context(self, rows):
        if not online():
            self.skipTest("no internet: supabase-js comes from the CDN")
        context = self.context()
        self.serve_as_site(context, config=(
            "window.MECU_HUB_CONFIG = {supabaseUrl: '%s', supabaseAnonKey: 'eyJ.test.anon',"
            " table: 'hub_estado', row: 'tablero', staleSeconds: 120};" % SUPABASE))
        calls = self.fake_supabase(context, rows)
        return context, calls

    def test_supabase_password_login_reads_the_board(self):
        fresh = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 20))
        context, calls = self.supabase_context([{"datos": FIXTURE, "actualizado": fresh}])
        page = self.page(context, SITE + HUB)
        self.assertEqual(page.evaluate("document.body.dataset.view"), "login")
        self.assertTrue(page.is_hidden("#demo-badge"))
        self.login(page, "dev@mecu.test", "mal")
        page.wait_for_function("document.getElementById('login-error').textContent !== ''")
        self.assertEqual(page.text_content("#login-error"), "El correo o la contraseña no coinciden.")
        self.login(page, "dev@mecu.test", "correcta")
        page.wait_for_function("document.body.dataset.view === 'tablero'")
        self.assertEqual(page.text_content("#titular"), "4 agentes trabajando.")
        self.assertEqual(page.text_content("#usuario"), "dev@mecu.test")
        self.assertTrue(page.is_hidden("#alerta"))
        rest = [c for c in calls if "/rest/v1/hub_estado" in c]
        self.assertTrue(rest)
        self.assertIn("id=eq.tablero", rest[0])
        self.assertIn("select=datos", rest[0])
        # The session is kept: a reload goes straight back in.
        page.reload()
        page.wait_for_function("document.body.dataset.view === 'tablero'")
        page.click("#salir")
        page.wait_for_function("document.body.dataset.view === 'login'")
        self.assertEqual(page.errors, [])

    def test_supabase_commit_request_goes_through_the_rpc(self):
        fresh = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 20))
        context, calls = self.supabase_context([{"datos": FIXTURE, "actualizado": fresh}])
        page = self.page(context, SITE + HUB + "#proyecto=Wanderbud")
        self.login(page, "dev@mecu.test", "correcta")
        page.wait_for_function("document.body.classList.contains('hub-en-proyecto')")
        page.fill("#v-msj", "Desde el hub")
        page.click("#v-commit")
        page.click("#push-ok")
        page.wait_for_function("document.getElementById('v-res').classList.contains('ok')", timeout=15000)
        rpc = [json.loads(c[4:]) for c in calls if c.startswith("rpc ")]
        self.assertEqual(len(rpc), 1)
        self.assertEqual(rpc[0]["p_proyecto"], "Wanderbud")
        self.assertEqual(rpc[0]["p_accion"], "commit")
        self.assertEqual(rpc[0]["p_mensaje"], "Desde el hub")
        self.assertEqual(rpc[0]["p_rama"], "main")
        # Only what the page showed, and never the file that may hold keys.
        self.assertEqual(rpc[0]["p_archivos"], ["Assets/Scripts/Jugador/Movimiento.cs", "Assets/Scripts/UI/MenuPausa.cs",
                                                 "Assets/Arte/portada.png"])
        self.assertIn("Commit abc1234", page.text_content("#v-res"))
        self.assertEqual(page.errors, [])

    def test_supabase_add_project_sends_only_the_folder_key(self):
        fresh = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 20))
        context, calls = self.supabase_context([{"datos": FIXTURE, "actualizado": fresh}])
        page = self.page(context, SITE + HUB)
        self.login(page, "dev@mecu.test", "correcta")
        page.wait_for_function("document.body.dataset.view === 'tablero'")
        page.click("#b-agregar")
        page.click(".hub-candidato:has-text('Dead Channel') label")
        page.click("#ag-ok")
        page.wait_for_function("document.getElementById('ag-res').classList.contains('ok')", timeout=15000)
        rpc = [json.loads(c[len("rpc-proyecto "):]) for c in calls if c.startswith("rpc-proyecto ")]
        self.assertEqual(rpc, [{"p_clave": "f8dd6c8c0f", "p_nombre": ""}])    # a key, never a path
        self.assertEqual(page.errors, [])

    def test_supabase_user_without_access(self):
        context, _ = self.supabase_context([])      # RLS hides the row from this user
        page = self.page(context, SITE + HUB)
        self.login(page, "dev@mecu.test", "correcta")
        page.wait_for_function("document.body.dataset.view === 'sin-acceso'")
        self.assertIn("dev@mecu.test", page.text_content("#sin-acceso-txt"))

    def test_supabase_old_data_shows_the_warning(self):
        old = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 600))
        context, _ = self.supabase_context([{"datos": FIXTURE, "actualizado": old}])
        page = self.page(context, SITE + HUB)
        self.login(page, "dev@mecu.test", "correcta")
        page.wait_for_function("document.body.dataset.view === 'tablero'")
        self.assertTrue(page.is_visible("#alerta"))
        self.assertIn("hace 10 min", page.text_content("#alerta"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
