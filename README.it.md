# First Chat – notifica iOS al primo messaggio in chat

Widget per OBS Studio che mostra una notifica in stile iPhone, con suono, **solo la prima volta** che ogni utente scrive in chat durante la live corrente. Tutti i messaggi successivi dello stesso utente vengono ignorati.

- Backend Node.js (un solo processo, limite di 160 MB nel container) con SQLite integrato
- Twitch EventSub via WebSocket: nessun polling, nessuna porta aperta su Internet
- Widget OBS (Browser Source) e dashboard separati, comunicazione in tempo reale via WebSocket
- Deployment con Docker Compose sul server Umbrel

## Come funziona la regola "primo messaggio"

| Garanzia | Come |
|---|---|
| Utente identificato dal **Twitch User ID** | `chatter_user_id` dell'evento `channel.chat.message`; cambi di nome non contano |
| Una notifica per utente per live | Tabella SQLite con chiave primaria `(live, user_id)`: l'inserimento riesce una volta sola |
| La "live" è lo **stream ID** di Twitch | Nuova live = nuovo ID = lista vuota. Una breve caduta dello streamer mantiene lo stesso ID e la lista |
| Nuova live riconosciuta | Evento `stream.online` + controllo una tantum di `GET /streams` all'avvio e a ogni riconnessione (recupera eventi persi) |
| Duplicati | Ogni `message_id` chat è elaborato una sola volta (persistente), più dedup dell'envelope EventSub |
| Riconnessioni | Cadute: nuova sessione e nuove sottoscrizioni con backoff. `session_reconnect`: migrazione senza perdere eventi |
| Riavvio del backend durante la live | Stato in `data/state.db`: nessuna notifica ripetuta |
| Lista condivisa lato server | Il browser non decide nulla: riceve solo le notifiche già filtrate |
| Audio non duplicato | Se più widget OBS sono connessi, solo il primo riproduce il suono; l'anteprima della dashboard è muta |

Fuori live (impostazione predefinita) i messaggi non generano notifiche e non vengono registrati: chi scrive prima dell'inizio riceve la notifica al primo messaggio dopo l'avvio della live. Bot comuni (Nightbot, StreamElements…) e i messaggi dello streamer sono ignorati; le liste si modificano dalla dashboard.

## Struttura

```
twitch-first-chat/
├── src/                  backend (server, logica primo messaggio, Twitch, suono)
├── public/overlay/       widget OBS (HTML/CSS/JS puro)
├── public/admin/         dashboard
├── test/                 finto Twitch + 33 test
├── umbrel/               pacchetto per l'App Store di Umbrel
├── scripts/              deploy SSH, demo, lint
├── .github/workflows/    CI e rilascio automatico (immagine su GHCR)
├── Dockerfile
├── docker-compose.yml    installazione con immagine pubblicata
└── .env.example
```

## 1. Credenziali Twitch

Serve **un'applicazione Twitch** (gratuita). Non servono redirect HTTPS né porte aperte: l'accesso usa il *Device Code Flow* (inserisci un codice su twitch.tv/activate).

1. Vai su <https://dev.twitch.tv/console/apps> e accedi (serve l'autenticazione a due fattori attiva sull'account).
2. **Register Your Application**
   - **Name**: un nome univoco, es. `FirstChat-TuoNome`
   - **OAuth Redirect URLs**: `http://localhost` (obbligatorio nel modulo, non viene usato)
   - **Category**: `Broadcaster Suite`
   - **Client Type**: `Confidential`
3. Apri l'app creata: copia il **Client ID**, poi **New Secret** e copia il **Client Secret**.

Permesso richiesto all'account: solo `user:read:chat` (lettura della chat). Gli eventi `stream.online`/`stream.offline` non richiedono permessi aggiuntivi.

Account da autorizzare: quello del **canale** (consigliato). In alternativa un account bot, impostando `TWITCH_CHANNEL` con il nome del canale.

## 2. Installazione

### Su Umbrel (consigliato, nessun terminale)

1. In umbrelOS apri **App Store → ⋯ → Community App Stores**.
2. Aggiungi `https://github.com/MichaelPiu/umbrel-store-michaelpiu` e aprilo.
3. Installa **Twitch First Chat** e aprila. La password della dashboard è quella mostrata da Umbrel per l'app.

I dati stanno nella cartella dati dell'app su Umbrel e sono inclusi nei backup di Umbrel. Gli aggiornamenti arrivano dall'App Store.

### Con Docker Compose

Usa `docker-compose.yml` e `.env.example` del repository (immagine `ghcr.io/michaelpiu/twitch-first-chat`, nessuna compilazione sul server). Istruzioni complete nel [README in inglese](README.md#option-b--docker-compose-any-linux-server).

### Via SSH dal Mac

```bash
./scripts/deploy-umbrel.sh umbrel@umbrel.local --verify-restart
```

Copia solo `docker-compose.yml` e `.env.example`, non sovrascrive mai `.env` né `data/`, fa un backup verificato di `data/` prima di ogni aggiornamento, controlla porta, healthcheck, dashboard e overlay. Le password SSH e sudo le digiti tu nel terminale.

## 3. Collegare Twitch

1. Apri la dashboard: **http://umbrel.local:3977/admin** (o l’IP del server) e accedi con la password (su Umbrel quella mostrata da Umbrel; con Docker `ADMIN_PASSWORD` o `data/admin-password.txt`).
2. Se non le hai messe nel `.env`, inserisci Client ID e Client Secret.
3. Premi **Collega Twitch**: compare un codice. Apri <https://www.twitch.tv/activate> con l'account del canale, inserisci il codice e autorizza.
4. Lo stato diventa *Twitch · Connesso*. I token restano solo sul server e vengono rinnovati automaticamente.

## 4. OBS Studio

Nella dashboard, sezione *Live corrente*, copia l'URL per OBS:

```
http://umbrel.local:3977/overlay?key=<chiave>
```

In OBS: **Sorgenti → + → Browser**

| Campo | Valore |
|---|---|
| URL | l'URL copiato dalla dashboard |
| Larghezza × Altezza | uguali alla tela: `1920×1080` oppure `2560×1440` |
| CSS personalizzato | lascia quello predefinito (sfondo trasparente) |
| Controlla l'audio tramite OBS | attivo, se vuoi regolare il suono dal mixer |
| Spegni la sorgente quando non visibile | **disattivo** |
| Aggiorna il browser quando la scena diventa attiva | disattivo |

Metti la sorgente **sopra** gli altri overlay. Usa una sola Browser Source e, se ti serve in più scene, aggiungila come *riferimento* (Aggiungi esistente), non come copia. Il widget si adatta da solo a 1080p e 1440p; senza notifiche è completamente trasparente.

Parametri URL opzionali: `&scale=1.2` (scala fissa), `&width=480` (larghezza in px).

### Stile Liquid Glass

La notifica è composta da strati sovrapposti: vetro traslucido con gradienti, bordo sottile luminoso, highlight speculare in alto, riflesso di luce che attraversa il vetro all'arrivo e poi si sposta lentamente, riflesso colorato preso dal colore chat dell'utente. Entra dall'alto con una leggera espansione e scompare risalendo. Tutte le animazioni usano solo transform/opacity (GPU).

Limite di OBS: la Browser Source è una pagina con sfondo trasparente, quindi non "vede" la scena che sta sotto. La sfocatura e la rifrazione del contenuto sottostante funzionano nel browser (anteprima in dashboard), ma in OBS la profondità del vetro è data dalla luce simulata. La leggibilità sopra gli overlay si regola con *Opacità sfondo* (predefinita 0,74).

## 5. Dashboard

- Stato connessione Twitch/EventSub, live in corso, widget OBS connessi
- Anteprima del widget e **notifica di prova** (non tocca la lista utenti)
- Notifiche e suono on/off, volume, durata, tema chiaro/scuro, posizione, dimensioni
- Avatar utente o icona Twitch, testo del primo messaggio (opzionale), testi personalizzabili
- Lista degli utenti notificati nella live corrente, rimozione singola, **azzeramento con conferma**
- Simulatore chat che passa dalla stessa logica dei messaggi reali
- Registro eventi in tempo reale

### Suono notifiche

Predefinito: un "ding" a due note sintetizzato nel browser, originale e royalty-free (nessun file Apple).

Dalla sezione **Suono notifiche** della dashboard puoi:

- **Carica audio** (o trascinare il file): MP3, WAV, OGG o M4A, massimo 10 MB (`SOUND_MAX_MB` nel `.env`)
- ascoltarlo con **Play** e fermarlo con **Stop**
- **Sostituisci audio** con un altro file, oppure **Ripristina predefinito**
- regolare **volume** e **Suono attivo**, e provare tutto con **Testa notifica completa**

Il formato viene verificato dal contenuto del file (firma binaria), non dall'estensione: immagini, eseguibili o pagine rinominate in `.mp3` vengono rifiutate. Il file è salvato in `data/sounds/` (volume Docker persistente) con un nome fisso; il nome originale serve solo per la visualizzazione. Il widget OBS riceve il cambio in tempo reale e scarica il nuovo audio da solo, senza ricaricare la sorgente. Usa solo audio che hai il diritto di trasmettere in live.

Autoplay: OBS consente l'audio senza interazione. In un browser normale il widget mostra *Clicca per attivare l'audio* finché non fai un clic; in dashboard i pulsanti Play/Test e l'interruttore *Audio in anteprima* fanno da sblocco.

## 6. Aggiornare e tornare indietro

- **Umbrel:** aggiorna dall'App Store quando compare la nuova versione.
- **Docker:** imposta `TFC_VERSION` nel `.env` e lancia `docker compose pull && docker compose up -d`. Per tornare alla versione precedente rimetti il numero precedente e rilancia gli stessi comandi.
- **Script SSH:** rilancialo; fa prima il backup (ultimi 10 in `backups/`).

## 7. Test e demo locale

```bash
npm install
npm test        # 33 test: logica chat con finto Twitch + suono personalizzato
npm run lint    # controlli statici senza dipendenze
npm run demo    # dashboard su http://localhost:3977/admin (password: demo)
```

I test verificano, con backend reale e finto server Twitch:

- Mario scrive 3 messaggi, Luca 51, un nuovo utente 1 → esattamente 3 notifiche
- cambio di nome dello stesso User ID → nessuna nuova notifica
- stesso messaggio consegnato due volte → una notifica
- bot e streamer ignorati; nessuna notifica fuori live
- caduta della connessione EventSub → sottoscrizioni ricreate, nessun duplicato
- `session_reconnect` di Twitch → migrazione senza nuove sottoscrizioni né duplicati
- widget OBS che si riconnette → nessun duplicato
- riavvio del backend durante la live → lista conservata
- live interrotta e ripresa con lo stesso stream ID → lista conservata
- nuova live (evento o rilevata all'avvio) → lista azzerata, ogni utente notificato di nuovo una volta
- un solo widget suona, l'anteprima mai; token scaduto rinnovato in automatico
- API protette da login e anti-CSRF; la dashboard non riceve mai token o secret
- suono: upload valido, rifiuto di file non audio (anche rinominati) e oltre 10 MB, sostituzione, eliminazione, persistenza dopo riavvio, aggiornamento live del widget, volume, nomi file ripuliti, migrazione dalla versione precedente

## Sicurezza

- Token OAuth e Client Secret solo nel database sul server (`data/state.db`, permessi 600), mai inviati al browser
- Dashboard protetta da password, cookie `HttpOnly`/`SameSite=Strict`, blocco dopo 5 tentativi errati
- Widget protetto da una chiave casuale nell'URL (rigenerabile dalla dashboard)
- Nessuna porta da aprire sul router: Twitch è raggiunto in uscita via WebSocket
- Per l'accesso da fuori casa usa la VPN che hai già (es. Tailscale su Umbrel), non il port forwarding
- Dietro un reverse proxy HTTPS imposta `SECURE_COOKIES=true` e `TRUST_PROXY=true`

## Risoluzione problemi

| Problema | Soluzione |
|---|---|
| Notifiche assenti | Dashboard: Twitch *Connesso*? Canale *In live*? (fuori live serve l'opzione *Anche quando sei offline*) |
| *OBS non connesso* | Controlla l'URL (chiave corretta) e che OBS raggiunga il server sulla porta 3977 |
| Nessun suono in OBS | *Suono* attivo, volume > 0, sorgente non mutata nel mixer di OBS |
| *Autorizzazione Twitch non valida* | Premi *Scollega* e poi *Collega Twitch* |
| Porta 3977 occupata | Cambia `HOST_PORT` in `.env` e riesegui il deploy |
| Container non parte | `sudo docker compose logs --tail 50` |
