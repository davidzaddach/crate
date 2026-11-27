# Crate for iPhone — V1

## Ziel

Crate auf dem iPhone mit gleichwertiger Library und Playlist-Ansicht als installierbare Web-App nutzen. Dateien sollen sowohl am Mac als auch am iPhone hinzugefügt werden können. Die Musik bleibt auf den Geräten; es gibt keinen Online-Musikspeicher und keine Benutzerkonten. Favoriten, Kommentare, neu hinzugefügte Dateien und Playliständerungen sollen auf beiden Geräten ankommen.

## V1 Umfang

- Alle Library-Tracks mit MP3-Datei auf das iPhone synchronisieren; Beats, die als WAV vorliegen, bleiben zunächst auf dem Mac.
- In der iPhone-Library Dateien aus der iOS-Dateien-App auswählen und hinzufügen können; mindestens mehrere MP3-Dateien auf einmal.
- Auf dem iPhone hinzugefügte Dateien in die Crate-Library auf dem Mac übertragen und dort indexieren, sobald beide Geräte synchronisieren.
- Auf dem iPhone neue Dateien direkt in den passenden, sichtbaren Crate-Ordnern ablegen können: `AI Songs`, `Beats` und `Songs`.
- Beim Sync iPhone-Dateien in den jeweils zugeordneten Mac-Ordner übernehmen, statt alle Uploads in einen gemeinsamen Eingangsordner zu legen.
- Neu hinzugefügte Mac-Dateien beim nächsten Sync in die iPhone-Library aufnehmen.
- Library auf dem iPhone mit Suche, Favoriten, Metadaten und verfügbaren Playlist-Zuordnungen nutzen.
- Playlists und ihre Reihenfolge, Track-Metadaten, Favoriten und Kommentare auf dem iPhone anzeigen.
- MP3s in der App herunterladen und offline abspielen.
- Im Hintergrund bzw. bei gesperrtem Display weiter abspielen, inklusive Sperrbildschirm-Steuerung.
- Favoriten, Kommentare und Playlist-Reihenfolge auf dem iPhone bearbeiten und beim nächsten Kontakt mit dem Mac zurücksynchronisieren.
- Änderungen offline lokal vormerken; bei erneutem Kontakt mit Crate übertragen.
- Auf dem Mac bleibt die vorhandene Crate-Datenbank die führende Datenquelle.

## Vorgeschlagene Umsetzung

Eine PWA (Web-App zum Home-Bildschirm hinzufügen) vermeidet App-Store- und Apple-Developer-Account-Verteilung. Die mobile Oberfläche kann Crates vorhandene HTML/CSS/JavaScript-Oberfläche und die vorhandenen DB-/Playlist-Modelle weiterverwenden.

Crate auf dem Mac stellt dafür einen gepaarten lokalen Sync-Endpunkt bereit. Beim ersten Verbinden koppelt das iPhone über einen QR-Code. Der Endpunkt liefert einen Library-Snapshot, Playlist-/Track-Änderungen und MP3-Dateien; Änderungen vom iPhone werden als kleine Änderungsmenge zurückgesendet. Der Web-App-Teil enthält keine Audiodateien und speichert keine Musik online.

Die Web-App kann als statische Website über HTTPS bereitgestellt werden. Das ist nur der App-Code; Library, Playlists und Audiodateien werden dadurch nicht öffentlich gespeichert. Für Offline-App-Shell und Service Worker reicht ein normaler HTTP-Endpunkt im Heimnetz nicht aus: Die Verbindung zwischen iPhone-Web-App und Mac muss deshalb vor Umsetzung auf einem echten iPhone technisch geklärt werden. Der Sync-Endpunkt braucht HTTPS oder eine gleichwertige, von iOS akzeptierte Transportlösung.

## Speicherort der Dateien

Der konkrete Speicherort ist noch nicht abschließend festgelegt. Als Arbeitsvorschlag gilt:

- Auf dem Mac bleiben Originaldateien in ihren bestehenden Ordnern. Crate verschiebt sie beim Sync nicht.
- Auf dem iPhone speichert Crate MP3-Kopien in seinem eigenen App-Speicher und ordnet sie über die stabile Track-ID zu. Der ursprüngliche Dateiname und Mac-Pfad bleiben als Metadaten erhalten. So kollidieren gleichnamige Dateien aus verschiedenen Mac-Ordnern nicht.
- Bei einer PWA liegt dieser App-Speicher innerhalb des Web-App-Speichers und erscheint nicht als normaler Crate-Ordner in der iPhone-Dateien-App. WebKit beschreibt den Origin Private File System als getrennten App-/Website-Speicher, der nicht zwingend einem sichtbaren Dateisystemordner entspricht. Vor der Übertragung der ganzen MP3-Sammlung müssen verfügbare Kapazität und dauerhafte Offline-Verfügbarkeit auf dem iPhone geprüft werden.
- Gewünschte Ordner auf dem iPhone: `AI Songs`, `Beats` und `Songs`. Neue Dateien sollen direkt dort abgelegt werden; Sync ordnet diese Kategorien den entsprechenden bestehenden Mac-Ordnern zu.
- Die PWA-Arbeitsannahme erfüllt sichtbare, frei verwaltbare Ordner in Apples Dateien-App nicht automatisch. Weil diese Ordner Teil des gewünschten Ablaufs sind, muss der iPhone-Prototyp zuerst klären, ob die benötigte Ordnerverwaltung ohne native iOS-App zuverlässig möglich ist. Falls nicht, braucht V1 einen nativen iPhone-Dateispeicher mit sichtbarem Crate-Dokumentordner.
- Die drei Zuordnungen werden beim Koppeln angezeigt und können später in den Crate-Einstellungen geändert werden. Originale außerhalb dieser Kategorien bleiben an ihrem bestehenden Ort und werden auf dem iPhone anhand ihrer Library-Zuordnung geführt.

## Ablagelogik beim Sync zum Mac

Die iPhone-Ordner sind Kategorien. Sie werden beim ersten Koppeln einmalig mit jeweils einem Mac-Zielordner verbunden:

| iPhone-Kategorie | Mac-Ziel beim Sync | Vorgabe |
|---|---|---|
| `AI Songs` | der vorhandene Mac-Ordner für Treblo-/Sonauto-Dateien | `/Users/david/Downloads/Treblo` |
| `Beats` | der Beat-Ordner | `/Users/david/Documents/Beats` |
| `Songs` | der Songs-Ordner | `/Users/david/Documents/Songs` |

Die Bezeichnung auf dem iPhone muss nicht mit dem Namen des Mac-Ordners übereinstimmen. Der Mac-Ordner kann also weiterhin `Treblo` heißen, während er auf dem iPhone als `AI Songs` erscheint.

Für die erste Crate-Konfiguration sind die Zielordner konkret:

- `AI Songs` → `/Users/david/Downloads/Treblo`
- `Beats` → `/Users/david/Documents/Beats`
- `Songs` → `/Users/david/Documents/Songs`

Für jede vom iPhone kommende Datei gilt:

1. Crate liest die Kategorie aus der iPhone-Ablage und legt die Datei im zugeordneten Mac-Zielordner ab.
2. Existiert dort noch kein gleichnamiger Song, wird der Originalname übernommen.
3. Existiert dort bereits eine Datei mit gleichem Namen, überschreibt Crate nichts. Die Datei wird als Konflikt angezeigt; vorgesehen ist ein neuer Name mit Suffix wie ` (iPhone)` oder eine manuelle Zielauswahl.
4. Nach erfolgreicher Ablage wird die Datei auf dem Mac indexiert. Erst danach erhält sie die normale Mac-Track-ID und erscheint in beiden Libraries.
5. Die iPhone-Kopie bleibt bis zur bestätigten Übernahme erhalten. Bei einem abgebrochenen oder fehlgeschlagenen Sync geht keine Datei verloren.

Dateien, die bereits auf dem Mac liegen, behalten ihren absoluten Mac-Pfad als Quelle. Beim Übertragen auf das iPhone wird zusätzlich nur die Kategorie gespeichert, damit sie in der virtuellen iPhone-Struktur unter `AI Songs`, `Beats` oder `Songs` erscheint. Dateien außerhalb der drei zugeordneten Mac-Ordner werden beim ersten Sync als `Nicht zugeordnet` gemeldet und nicht automatisch verschoben.

Die Ordnerzuordnung wird in den Crate-Einstellungen gespeichert und kann später geändert werden. Eine Änderung der Zuordnung verschiebt vorhandene Mac-Dateien nicht rückwirkend; sie gilt nur für neue Übertragungen, sofern der Nutzer nicht ausdrücklich eine Neuordnung startet.

## Betriebsbedingungen und Grenzen

- Für Synchronisierung muss Crate auf dem Mac laufen und beide Geräte müssen den Mac erreichen können.
- Offline-Wiedergabe benötigt zuvor heruntergeladene MP3s und freien iPhone-Speicher.
- Bei einer PWA müssen große Erstübertragungen im Vordergrund laufen; V1 zeigt daher Fortschritt und kann fortgesetzt werden, wenn die App erneut geöffnet wird.
- Sync-Konflikte werden zunächst feldweise behandelt: Mac- und iPhone-Änderungen an verschiedenen Feldern bleiben erhalten; bei gleichzeitiger Änderung desselben Felds gewinnt die zuletzt gespeicherte Änderung. Die App zeigt Konflikte an.
- Die iPhone-Oberfläche umfasst Library, Playlists, Suche/Filter, Player, Favoriten, Kommentare und das Hinzufügen unterstützter Audiodateien. Dateioperationen und Audioanalyse bleiben Mac-Aufgaben.
- Beim Hinzufügen übernimmt das iPhone ausgewählte Audiodateien zunächst in Crates lokalen iPhone-Speicher. Beim Sync sendet es neue Dateien an den Mac; Crate auf dem Mac übernimmt die bestehende Analyse und Library-Indizierung.

## Umsetzungsschritte

0. Technischer Prototyp auf dem iPhone: Home-Screen-Installation, Offline-App-Shell, lokale MP3-Wiedergabe und Sperrbildschirm-Steuerung; dabei HTTPS-Verbindung zum Mac klären.
1. Mobile Sync-Datenmodell: stabile Track-IDs, Snapshot, Änderungsmarken und Warteschlange für neu hinzugefügte Dateien.
2. Gekoppelter Mac-Endpunkt für Snapshot, MP3-Transfer, Datei-Upload und Änderungen.
3. Mobile PWA mit installierbarem Manifest, lokaler Offline-Datenbank und Download-/Upload-Fortschritt.
4. Sync für neue Dateien, Favoriten, Kommentare und Playlist-Reihenfolge.
5. Gleichwertige iPhone-Ansichten für Library und Playlists; Prüfung auf echten Geräten.

## Entscheidungen für den Start

- V1 soll über den Home-Bildschirm installierbar sein. Ob die Umsetzung eine PWA bleiben kann, hängt davon ab, ob sie die sichtbaren Crate-Ordner in Apples Dateien-App unterstützt; der Prototyp muss das klären.
- Synchronisierung und Erstübertragung laufen lokal zwischen iPhone und Mac; Musikdateien werden nicht in einen Cloud-Speicher geladen.
- MP3 ist das iPhone-Audioformat für V1. WAV-/Beat-Dateien können später optional ergänzt werden.
