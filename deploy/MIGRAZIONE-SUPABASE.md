# Migrazione del database GymIN su un nuovo progetto Supabase

Workflow: **Actions → Migrazione GymIN (una tantum) → Run workflow**, scrivendo `MIGRA`
(file `.github/workflows/migra-gymin.yml`).

Il vecchio progetto viene **solo letto**. Il nuovo deve essere **vuoto** (appena creato):
se ha già tabelle o utenti il workflow si ferma senza scrivere.

> Niente password, chiavi o stringhe di connessione in chat, nel repo o nei file:
> vanno solo nei pannelli (GitHub Secrets, Supabase, Cloudflare, `.env` del PC palestra).

## 1. Prima di lanciare

1. Nuovo account Supabase `gymin@ipamedia.it` → organizzazione e progetto **GymIN**,
   regione UE (Irlanda `eu-west-1` come NestIN), Postgres 17. Salvare la password del DB
   nel gestore password.
2. Nel nuovo progetto: **Database → Extensions** → attivare `pg_cron` e `pg_net`
   (il workflow prova comunque a crearle).
3. GitHub → Settings → Secrets and variables → Actions → **Secrets**:

| Secret | Contenuto |
|---|---|
| `MIGRA_OLD_DB_URL` | progetto **attuale** (`aqkcwdevnxwduhvcgndz`), Connect → **Session pooler** (porta 5432) |
| `MIGRA_NEW_DB_URL` | progetto **nuovo**, Connect → **Session pooler**: `postgresql://postgres.<ref>:<PASSWORD>@aws-0-<regione>.pooler.supabase.com:5432/postgres` |
| `MIGRA_SUPABASE_ACCESS_TOKEN` | facoltativo: token personale dell'account **nuovo** (supabase.com/dashboard/account/tokens) per pubblicare le Edge Functions |

Se la password contiene `@ # / : ?` va scritta codificata (es. `@` → `%40`).

4. Lanciare a palestra chiusa (dopo le 21, niente import automatico in corso): il passo
   finale confronta i conteggi e un ingresso nel frattempo darebbe una differenza.

## 2. Cosa fa il workflow

1. legge dal vecchio ruoli, schemi (`public`, `test`, `monitor`), dati, utenti e password
   (`auth`), storage, job `pg_cron` (es. `report-serale`) e trigger su `auth.users`;
2. carica tutto nel nuovo in un'unica transazione;
3. sostituisce `<vecchio-ref>.supabase.co` con il nuovo in `report_config.url` e nelle
   funzioni SQL;
4. pubblica `send-mail` e `report-serale` (`--no-verify-jwt`: controllano da sole
   token staff / `x-report-token`), se c'è il token;
5. confronta i conteggi tabella per tabella e fallisce se differiscono;
6. cancella sempre i file in chiaro dal runner.

Per un controllo in più: **Actions → Verifica GymIN (solo lettura)** (vecchio e nuovo).

## 3. Passaggi a mano dopo la copia (nuovo progetto)

**Supabase → Authentication**
- URL Configuration: Site URL `https://ipamedia-gymin.github.io/GymIN/`
  (poi `https://gymin.ipamedia.it/` quando il dominio è attivo); Redirect URLs:
  `https://ipamedia-gymin.github.io/GymIN/**` e `https://gymin.ipamedia.it/**`.
- Emails → SMTP Settings: host `smtp-relay.brevo.com`, **porta 465** (con 587 il reset
  password va in timeout), utente = login SMTP Brevo, password = **nuova chiave SMTP**
  dedicata a GymIN Auth, mittente `gymin@ipamedia.it`, nome "GymIN".
- Template email (reset password) e Rate Limits: copiarli dal vecchio progetto.
- Attivare **Leaked password protection**.

**Supabase → Data API**: in Exposed schemas aggiungere `test` (sito di test /test/).

**Supabase → Edge Functions → Secrets**: `BREVO_API_KEY` (nuova chiave **API** Brevo
per GymIN), `MAIL_FROM=gymin@ipamedia.it`, `ALLOWED_ORIGINS=https://ipamedia-gymin.github.io,https://gymin.ipamedia.it`,
eventuale `REPORT_TO`. Se il workflow non le ha pubblicate: deploy di `send-mail` e
`report-serale` con "Verify JWT" spento.

**Supabase → SQL Editor** (controlli):
```sql
select jobname, schedule, active from cron.job;      -- deve esserci report-serale
select url is not null as email_attiva, url like '%<nuovo-ref>%' as url_ok from report_config;
```
Se usate IPA Monitor: `alter role monitor_ro with login password '...';` (le password dei
ruoli non viaggiano con il dump).

**Brevo**: mittente `GymIN <gymin@ipamedia.it>`; nuove chiavi SMTP (Auth) e API (Edge).

## 4. Passaggio del sito sul nuovo progetto

1. PR che aggiorna `web/config.js` (`SUPABASE_URL`, `SUPABASE_ANON_KEY` = chiave
   publishable/anon del nuovo, `MAILER_API_URL` = `https://<nuovo-ref>.supabase.co/functions/v1/send-mail`);
   se usate le Variables del repo `SUPABASE_URL` / `SUPABASE_ANON_KEY`, aggiornare anche quelle.
   Con Cloudflare Workers: Secrets `SUPABASE_URL` e `SUPABASE_ANON_KEY` su ogni Worker.
2. PC palestra, `.env`: `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` del nuovo; poi
   prova import (`npm.cmd`). Tablet ingressi: ricaricare la pagina.
3. Nel **vecchio** progetto spegnere il report serale per non avere email doppie:
   `select cron.unschedule('report-serale');`
4. Secret `SUPABASE_DB_URL` (backup notturno) → nuovo progetto, stessa `BACKUP_PASSPHRASE`;
   lanciare "Backup notturno database" e poi "Prova ripristino backup".
5. Verifiche: login staff, reset password (email da gymin@, non in spam), invio email
   dall'app, ingresso al tornello, import, report serale delle 20.

## 5. Dopo

- Cancellare i secrets `MIGRA_OLD_DB_URL`, `MIGRA_NEW_DB_URL`, `MIGRA_SUPABASE_ACCESS_TOKEN`
  e il token personale nella dashboard Supabase.
- Tenere il vecchio progetto in sola lettura circa 2 settimane come rollback, poi pausa.
