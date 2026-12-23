# Stubstage listing

## Summary (max 132 characters, 131)
Bestimme, was deine API als Nächstes sagt. Mocke fetch/XHR-Antworten auf gewählten Seiten: der Reihe nach, langsam oder fehlerhaft.

## Description
Stubstage beantwortet die Anfragen deiner Seite mit den Antworten, die du wählst. Teste einen langsamen Server, einen Fehler, eine leere Liste oder einen seltenen Fall in unter einer Minute, ohne Proxy, ohne Server und ohne Codeänderungen.

DAS KANNST DU TUN
• Beantworte eine Anfrage mit eigenem Status, eigenen Headern und eigenem Body
• Antworte der Reihe nach: Erfolg beim ersten Mal, ein Fehler beim zweiten, danach wieder Erfolg. Oder wähle eine Antwort zufällig
• Bremse eine Anfrage aus oder lass sie scheitern: ein Netzwerkfehler, ein Timeout oder eine abgebrochene Antwort
• Ändere, was gesendet wird: bearbeite den Body der Anfrage, bevor sie den Server erreicht, oder Status und Body der echten Antwort, bevor die Seite sie sieht
• Leite Anfragen um und füge Header hinzu, ändere oder entferne sie
• Fasse Mocks zu Szenen zusammen, etwa „Bezahlung schlägt fehl“, und schalte eine ganze Szene ein oder aus
• Sieh im Protokoll, welcher Mock jede Anfrage beantwortet hat und welche an den echten Server ging
• Mache jede Anfrage aus dem Protokoll mit einem Klick zu einem Mock
• Teile Mocks als einfache JSON-Dateien, zum Beispiel in Git

STÖRT NICHT BEI DER ARBEIT
• Funktioniert für fetch und XMLHttpRequest, auch bei der ersten Anfrage der Seite
• Wird Seite für Seite eingeschaltet. Chrome fragt zuerst nach, und andere Seiten bleiben aus
• Schalte eine Seite mit einem Klick aus. Das Symbol zeigt, wie viele Anfragen gemockt wurden
• Arbeitet in einem Panel neben deiner Seite, in Hell und Dunkel

PRIVATSPHÄRE VON ANFANG AN
• Kein Konto und keine Anmeldung
• Kein Tracking und keine Analytics
• Deine Mocks bleiben auf deinem Computer. Stubstage hat keinen eigenen Server und sendet uns nichts
• KI ist optional. Wenn du sie einschaltest, gehen Daten an den Anbieter deiner Wahl, nur wenn du auf Senden drückst
• Kein Remote-Code

GUT ZU WISSEN
• Stubstage mockt Anfragen, die von der Seite gestellt werden. Ganze HTML-Seiten und Anfragen von Web Workern werden nicht gemockt.
• Umleitungen und Header-Änderungen nutzen die Regeln von Chrome selbst, daher sieht Stubstage nicht immer, ob Chrome sie angewendet hat. Sie können auch Anfragen von Workern, Live-Event-Streams und Serverumleitungen betreffen.

Kostenlos. Website und Dokumentation: https://stubstage.com
