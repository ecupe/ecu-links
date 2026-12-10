// Configuración del hub privado (mecu-interactive/hub/).
//
// Pegá acá la URL y la anon key de tu proyecto de Supabase
// (Supabase → Project Settings → API). La anon key (o la "publishable key") es pública:
// puede estar en este repo, porque lo que protege los datos son las reglas RLS de la base.
//
// NUNCA pegues acá la service_role key (ni la "secret key"): esa solo vive en la PC del tablero.
//
// Con los marcadores ("PEGAR_..."), el hub publicado diría que falta configurarlo y en localhost
// entraría en modo demo. Para probar el demo en tu PC, abrí el hub con ?demo.
window.MECU_HUB_CONFIG = {
  supabaseUrl: "https://stfnuxstpqvfdratkqtd.supabase.co",   // proyecto MECU TEAM
  supabaseAnonKey: "sb_publishable_6wyBxbPegbdd49J2HRk2Ww_JTiJwHZD",   // clave pública (publishable)
  table: "hub_estado",                       // tabla que llena el tablero local
  row: "tablero",                            // fila que se lee (columna id)
  staleSeconds: 120                          // más viejo que esto: la PC está apagada
};
