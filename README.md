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

Il repository deve contenere il codice, il lockfile, `study.enc.json` e la cartella `study-assets/`. **Non aggiungere `data/` o `.share-key` a Git.** Il workflow incluso compila il lettore e pubblica `dist/` su Pages. Per un nuovo repository selezionare GitHub Actions come origine di Pages e assicurarsi che il branch predefinito sia `main`.

Con i dati disponibili sul computer, `npm run build` genera un catalogo cifrato leggero, con metadati e miniature PNG della prima immagine, e pacchetti binari separati contenenti i pixel originali. I pacchetti sono compressi GZIP senza perdita e cifrati; la build verifica byte per byte il risultato della decompressione e decifratura rispetto ai pixel sorgenti. Nessuna riduzione della matrice, della profondità in bit o del numero di immagini. I metadati tecnici necessari al lettore sono conservati nel catalogo; i DICOM completi rimangono in `data/`.

Il browser scarica inizialmente solo il catalogo. Dopo l'accesso, mostra tutte le miniature e apre automaticamente la prima serie alla prima immagine. Le altre serie non vengono scaricate fino alla selezione. Anche dentro una serie il caricamento procede a blocchi: al massimo 16 frame o circa 4 MiB di pixel grezzi per pacchetto, salvo il caso di un singolo frame più grande. La scritta “Caricamento immagini…” e la percentuale compaiono durante i download. Il cambio di serie annulla le richieste della precedente; una cache LRU di 64 MiB evita di riscaricare i blocchi usati di recente.

Nel workflow GitHub, dove i dati locali non sono presenti, la build riutilizza catalogo e pacchetti già cifrati. Dopo l'importazione di nuove serie, eseguire di nuovo la build e aggiornare `study.enc.json` e `study-assets/` nel repository. La cifratura genera nuovi IV e nuove impronte dei pacchetti a ogni build locale.

La chiave viene generata una sola volta nel file locale `.share-key`. Il destinatario può inserirla nella schermata di apertura, oppure ricevere il link `https://<utente>.github.io/<repository>/#key=<chiave>`. Il frammento non viene inviato nella richiesta HTTP e viene rimosso dalla barra degli indirizzi durante l'apertura. Chiunque possieda il link completo può aprire l'esame: condividerlo soltanto con i destinatari previsti. Non ci sono revoca individuale o scadenza automatica dei link; copie già scaricate non possono essere revocate.

La cifratura usa AES-256-GCM e PBKDF2-SHA256, con salt e IV casuali. Nome paziente, metadati ed immagini sono nel pacchetto cifrato, non nel codice pubblico. Il sito distribuito richiede HTTPS o localhost per la Web Crypto API.

## Comandi del lettore

- Rotella e tasti freccia: sezione precedente/successiva.
- Campo numerico e cursore: salto alla sezione.
- Spazio: riproduzione/pausa.
- Contrasto: selezionare lo strumento e trascinare il cursore orizzontale; a destra il contrasto aumenta, a sinistra diminuisce. Il 100% corrisponde alla finestra iniziale. Il trascinamento sull'immagine resta disponibile per regolare finestra e livello.
- Sposta: trascinamento dell'immagine.
- Zoom: selezionare lo strumento e trascinare il cursore orizzontale; sono disponibili anche trascinamento verticale sull'immagine e Ctrl + rotella.
- Adatta: mostra tutta l'immagine nella finestra. La percentuale indica l'ingrandimento reale rispetto ai pixel fisici dello schermo, anche durante l'adattamento.
- 1:1 pixel: un pixel sorgente per pixel fisico dello schermo sull'asse orizzontale, mantenendo le proporzioni DICOM. Il canvas usa la densità effettiva del display, senza il precedente limite 2×. Il 100% non equivale più al riempimento della finestra.
- Interpolazione: Lineare per la visualizzazione ridimensionata oppure Nessuna (pixel) per vedere i campioni senza interpolazione. Non vengono applicati filtri di nitidezza o alterazioni ai pixel originali. A 1:1 con pixel quadrati e senza spostamenti, i pixel sono allineati alla griglia dello schermo.
- Contrasto DICOM: segue finestra e livello di ogni fotogramma, anziché mantenere quelli della prima sezione. Una regolazione manuale del contrasto o del livello viene mantenuta durante la navigazione; il pulsante riattiva le impostazioni DICOM senza cambiare scala o posizione.
- R o doppio clic: ripristino di finestra, zoom e posizione.
- Schermo intero: pulsante in alto a destra.

## Compatibilità e limiti

Lettura di DICOM Enhanced MR multiframe e immagini singole: monocromatici a 8/16 bit signed/unsigned, RGB e YBR_FULL, Explicit/Implicit VR Little Endian ed Explicit VR Big Endian non compressi. Rescale e metadati dei gruppi funzionali Enhanced vengono letti per frame. Le codifiche DICOM JPEG/JPEG-LS/JPEG2000 non sono ancora supportate: la build si interrompe indicando il problema, senza sostituire i pixel con anteprime. Il sito usa DecompressionStream per il GZIP: richiede un browser aggiornato.

L'ordinamento dei file usa Instance Number, mentre i frame di un oggetto multiframe mantengono l'ordine originale. Il lettore visualizza sezioni e ricostruzioni già presenti nel CD; non ricostruisce nuovi piani MPR. Orientamento e spessore sono mostrati quando presenti nei metadati. Non vengono effettuate interpretazioni diagnostiche. Il software non è un dispositivo medico certificato e non sostituisce una workstation diagnostica.

Dipendenza: `dicom-parser` (MIT); la licenza è inclusa nella build.
