// Moteur navigateur : SQLite compilé en WebAssembly (sql.js).
// Chargement exclusivement depuis vendor/ : aucun CDN ni réseau externe.
const SOURCES = [{ js: 'vendor/sql-wasm.js', base: 'vendor/' }];

function chargerScript(src) {
  return new Promise((ok, ko) => {
    const s = document.createElement('script'); s.src = src; s.onload = ok;
    s.onerror = () => ko(new Error('fichier local introuvable : ' + src)); document.head.append(s);
  });
}

let SQL = null;
export async function chargerSqlJs() {
  if (SQL) return SQL;
  let derniere;
  for (const src of SOURCES) {
    try {
      await chargerScript(src.js);
      SQL = await window.initSqlJs({ locateFile: (f) => src.base + f });
      return SQL;
    } catch (e) { derniere = e; }
  }
  throw new Error('SQLite WebAssembly local indisponible (' + derniere.message + '). Exécutez npm install puis npm run vendor. Aucun CDN ne sera contacté.');
}

export async function creerMoteur(octets) {
  const S = await chargerSqlJs();
  const db = octets ? new S.Database(octets) : new S.Database();
  return {
    exec: (sql) => { db.exec(sql); },
    run: (sql, p = []) => { db.run(sql, p); },
    all(sql, p = []) {
      const st = db.prepare(sql);
      try {
        st.bind(p);
        const lignes = [];
        while (st.step()) lignes.push(st.getAsObject());
        return lignes;
      } finally { st.free(); }
    },
    // export() ferme et rouvre la base : les pragmas sont perdus, l'appelant les réapplique.
    export: () => db.export(),
    close: () => db.close(),
  };
}
