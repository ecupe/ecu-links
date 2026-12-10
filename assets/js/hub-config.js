// Configuración del hub privado (mecu-interactive/hub/).
//
// Pegá acá la URL y la anon key de tu proyecto de Supabase
// (Supabase → Project Settings → API). La anon key (o la "publishable key") es pública:
// puede estar en este repo, porque lo que protege los datos son las reglas RLS de la base.
//
// NUNCA pegues acá la service_role key (ni la "secret key"): esa solo vive en la PC del tablero.
//
// Mientras queden los marcadores, el hub en mateoamendano.com dice que falta configurarlo,
// y en localhost entra en modo demo con datos de prueba.
window.MECU_HUB_CONFIG = {
  supabaseUrl: "PEGAR_URL_DE_SUPABASE",      // por ejemplo "https://abcdefghijkl.supabase.co"
  supabaseAnonKey: "PEGAR_ANON_KEY",         // empieza con "eyJ..." o con "sb_publishable_..."
  table: "hub_estado",                       // tabla que llena el tablero local
  row: "tablero",                            // fila que se lee (columna id)
  staleSeconds: 120                          // más viejo que esto: la PC está apagada
};
