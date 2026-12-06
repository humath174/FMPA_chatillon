// Connexion PostgreSQL (Supabase) + création automatique des tables.
const { Pool } = require('pg');

let pool;
let pretPromise;

function getPool() {
  if (pool) return pool;
  const brut = process.env.DATABASE_URL;
  if (!brut) throw Object.assign(new Error('DATABASE_URL non configurée'), { status: 500 });
  const url = new URL(brut);
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);
  url.searchParams.delete('sslmode'); // le SSL est configuré ci-dessous
  pool = new Pool({
    connectionString: url.toString(),
    ssl: local ? false : { rejectUnauthorized: false },
    max: 3, // peu de connexions : fonctions serverless
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 10000,
  });
  return pool;
}

const SCHEMA = `
create table if not exists equipes (
  id text primary key,
  nom text not null
);
create table if not exists agents (
  id text primary key,
  grade text not null default '',
  nom text not null,
  prenom text not null default '',
  equipe_id text not null references equipes(id)
);
create table if not exists fmpa (
  id text primary key,
  date text not null,
  equipe_id text not null,
  equipe text not null,
  theme text not null default 'FMPA',
  responsable text not null default '',
  duree text not null default '',
  created_at timestamptz not null default now(),
  lignes jsonb not null
);
alter table fmpa add column if not exists formateur2 text not null default '';
alter table fmpa add column if not exists heure_debut text not null default '';
alter table fmpa add column if not exists heure_fin text not null default '';
alter table fmpa add column if not exists formateurs jsonb not null default '[]'::jsonb;
create index if not exists fmpa_date_idx on fmpa (date);
-- Programme : un thème de FMPA par mois et par équipe
create table if not exists programme (
  mois text not null,
  equipe_id text not null,
  theme text not null,
  primary key (mois, equipe_id)
);
alter table programme enable row level security;
-- Infirmiers : grade abrégé « INF »
update agents set grade = 'INF' where upper(grade) in ('INFP', 'INFIRMIER', 'INFIRMIERE', 'INFIRMIÈRE');
-- Bloque l'accès via l'API publique de Supabase : seule l'application (connexion directe) lit les données.
alter table equipes enable row level security;
alter table agents enable row level security;
alter table fmpa enable row level security;
`;

async function initialiser() {
  const p = getPool();
  await p.query(SCHEMA);
  const { rows } = await p.query('select count(*)::int as n from equipes');
  if (!rows[0].n) {
    for (const n of [1, 2, 3, 4]) {
      await p.query('insert into equipes (id, nom) values ($1, $2) on conflict do nothing', [`eq${n}`, `Équipe ${n}`]);
    }
  }
}

// À appeler avant chaque requête : ne fait le travail qu'une fois par instance.
function pret() {
  if (!pretPromise) pretPromise = initialiser().catch((e) => { pretPromise = null; throw e; });
  return pretPromise;
}

const query = (text, params) => getPool().query(text, params);

module.exports = { query, pret };
