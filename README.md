# Nachbestellungen

Nachbestellungen für Verbrauchsmaterial im TEC-Bereich. Das Plugin nutzt die vorhandenen Verbrauchsmaterialien und Bestände aus dem Inventar und bucht gelieferte Ware direkt über die normale Bestandsanpassung zurück.

## Funktionen

- Artikel unter Mindestbestand mit Bestand, Mindestbestand, Liefervorschlag, Lieferant und Lagerort sehen.
- Neue Bestellung für einen Artikel anlegen: Menge (mit Vorschlag vorbelegt) und optionale Notiz. Eine offene Bestellung pro Artikel verhindert Doppelbestellungen.
- Offene Bestellungen mit Lieferant, Wert, Notiz und Bestelldatum verfolgen.
- **Geliefert buchen** reserviert die Bestellung zuerst für die Buchung, erhöht dann den Bestand über `/api/inventory/consumables/:id/adjust` mit dem Grund `Nachbestellung` und schließt die Bestellung danach als geliefert ab.
- Offene Bestellungen stornieren, ohne den Bestand zu ändern.
- Erledigte Bestellungen gesammelt löschen.

## Sicherheit der Lieferbuchung

Die Buchung läuft in drei Zuständen: `ordered` (offen), `receiving` (wird gebucht) und `delivered` (geliefert).

- Nur eine Person bzw. ein Tab kann eine Bestellung mit `POST /orders/:id/receiving` für die Buchung reservieren. Weitere Versuche erhalten einen Konflikt und erhöhen den Bestand nicht.
- Nach erfolgreicher Bestandsbuchung schließt `POST /orders/:id/received` die Bestellung ab.
- Schlägt die Bestandsbuchung mit einem Clientfehler ab, wird die Reservierung über `POST /orders/:id/release` wieder aufgehoben. Bei einem Verbindungsfehler bleibt die Bestellung als „Wird gebucht“ sichtbar; in der Oberfläche kann sie dann gezielt als geliefert abgeschlossen oder die Buchung abgebrochen werden, ohne den Bestand ein zweites Mal zu erhöhen.

Der Bestand wird immer aus dem Inventar gelesen und über die vorhandene Inventar-API gebucht. Das Plugin speichert nur die Bestellvorgänge und Momentaufnahmen von Name, Einheit, Lieferant und Preis, damit die Historie auch nach Umbenennungen lesbar bleibt.

## Berechtigung

`inventory.view` – alle Konten mit Inventaransicht sehen die Seite und die Bestellungen (nur zur Ansicht).

Zum Bestellen, Buchen, Abschließen, Stornieren und Löschen wird zusätzlich `inventory.manage` benötigt (TEC-Team und Administration).

## API

- `GET /orders` – Bestellungen, Kennzahlen, Ansichtsrechte und Grenzen.
- `POST /orders` – Bestellung anlegen.
- `POST /orders/:id/receiving` – Lieferbuchung starten und Bestellung reservieren.
- `POST /orders/:id/release` – Reservierung aufheben, Bestellung wieder öffnen.
- `POST /orders/:id/received` – Bestellung nach erfolgreicher Bestandsbuchung als geliefert markieren.
- `DELETE /orders/:id` – offene oder erledigte Bestellung löschen (nicht während einer laufenden Buchung).
- `POST /orders/clear-delivered` – alle erledigten Bestellungen löschen.

## Speicher

Die Bestellungen liegen im Plugin-Speicher unter dem Schlüssel `orders`. Es passen höchstens 80 offene und insgesamt 200 Bestellungen hinein; bei Bedarf werden die ältesten erledigten Einträge entfernt. Notizen sind auf 240 Zeichen begrenzt, Mengen auf 1 bis 1.000.000. Zusätzlich prüft das Plugin die Größe des Speicherwerts (maximal etwa 230.000 Zeichen).
