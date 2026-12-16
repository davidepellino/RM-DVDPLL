# Studio · DICOM viewer

Lettore web minimale per condividere un esame: paziente ed esame in alto, serie a sinistra, immagini originali al centro. Nessun servizio di analytics, font remoto o caricamento di file richiesto al destinatario.

## Anteprima locale

```powershell
npm ci
npm start
```

Aprire `http://127.0.0.1:4173`. Il server locale è limitato a questo computer.

## Aggiungere le serie

```powershell
npm run import -- 'F:\DICOM'
npm run build
```

L'importazione mantiene le serie precedenti, evita duplicati e raggruppa i file per Series Instance UID. I dati originali restano in `data/`, esclusa da Git. Il destinatario apre le serie già incluse nel sito, senza dover selezionare file dal proprio computer.

## Pubblicazione su GitHub Pages

Il repository deve contenere il codice, il lockfile e `study.enc.json`. **Non aggiungere `data/` o `.share-key` a Git.** Il workflow incluso compila il lettore e pubblica `dist/` su Pages. Per un nuovo repository selezionare GitHub Actions come origine di Pages e assicurarsi che il branch predefinito sia `main`.

Con i dati disponibili sul computer, `npm run build` genera il pacchetto cifrato e ne verifica l'integrità rispetto ai DICOM originali. Nel workflow GitHub, dove i dati locali non sono presenti, la build riutilizza il pacchetto già cifrato. Dopo l'importazione di nuove serie, eseguire di nuovo la build e aggiornare `study.enc.json` nel repository.

La chiave viene generata una sola volta nel file locale `.share-key`. Il destinatario può inserirla nella schermata di apertura, oppure ricevere il link `https://<utente>.github.io/<repository>/#key=<chiave>`. Il frammento non viene inviato nella richiesta HTTP e viene rimosso dalla barra degli indirizzi durante l'apertura. Chiunque possieda il link completo può aprire l'esame: condividerlo soltanto con i destinatari previsti. Non ci sono revoca individuale o scadenza automatica dei link; copie già scaricate non possono essere revocate.

La cifratura usa AES-256-GCM e PBKDF2-SHA256, con salt e IV casuali. Nome paziente, metadati ed immagini sono nel pacchetto cifrato, non nel codice pubblico. Il sito distribuito richiede HTTPS o localhost per la Web Crypto API.

## Comandi del lettore

- Rotella e tasti freccia: sezione precedente/successiva.
- Campo numerico e cursore: salto alla sezione.
- Spazio: riproduzione/pausa.
- Contrasto: selezionare lo strumento e trascinare il cursore orizzontale; a destra il contrasto aumenta, a sinistra diminuisce. Il 100% corrisponde alla finestra iniziale. Il trascinamento sull'immagine resta disponibile per regolare finestra e livello.
- Sposta: trascinamento dell'immagine.
- Zoom: selezionare lo strumento e trascinare il cursore orizzontale; sono disponibili anche trascinamento verticale sull'immagine e Ctrl + rotella.
- R o doppio clic: ripristino di finestra, zoom e posizione.
- Schermo intero: pulsante in alto a destra.

## Compatibilità e limiti

Verificato con la serie Enhanced MR multiframe presente sul disco: 28 frame, 320 × 320, pixel originali a 16 bit. Lettura di DICOM monocromatici a 8/16 bit, signed/unsigned, Explicit e Implicit VR Little Endian non compressi; rescale e metadati dei gruppi funzionali Enhanced vengono letti per frame. Le sequenze compresse JPEG/JPEG-LS/JPEG2000 e altre codifiche non sono ancora supportate e vengono segnalate senza sostituire i pixel con anteprime.

Le serie nuove dovranno essere verificate quando disponibili. L'ordinamento dei file usa Instance Number, mentre i frame di un oggetto multiframe mantengono l'ordine originale. Il lettore visualizza le sezioni acquisite; non ricostruisce nuovi piani MPR. Orientamento e spessore sono mostrati quando presenti nei metadati. Non vengono effettuate interpretazioni o elaborazioni diagnostiche. Il software non è un dispositivo medico certificato e non sostituisce una workstation diagnostica.

Dipendenza: `dicom-parser` (MIT); la licenza è inclusa nella build.
