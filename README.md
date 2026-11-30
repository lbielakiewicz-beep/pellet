# Mój dom – zużycie i zapas pelletu

Aplikacja na telefon (PWA) do zapisywania dosypanych worków, zakupów i dostawców.
Prognozuje, na ile wystarczy pelletu i kiedy zamówić kolejną dostawę.

- działa bez internetu, dane trzyma **tylko na telefonie** (localStorage),
- kopia zapasowa: plik JSON (wysyłka mailem / zapis na Dysku), import z pliku, eksport CSV do Excela,
- bez serwera, bez kont, bez kroku budowania – zwykłe pliki HTML/CSS/JS.

## Jak liczy prognozę

1. **Stan magazynu** = ostatni spis z natury + zakupy − dosypane worki.
2. **Model zużycia**: `kg/dobę = a + b × max(0, 18 °C − średnia temperatura dnia)`.
   Pellet wsypany przy jednym dosypaniu spala się do następnego, więc z okresów
   między dosypaniami (ostatnie 120 dni) i temperatur z Open-Meteo dopasowywane są `a` i `b`.
   - za mało danych lub brak lokalizacji → średnie zużycie z ostatnich 30 dni,
   - brak danych → zużycie wpisane w Ustawieniach.
3. **Symulacja dzień po dniu**: przez 16 dni prognoza pogody, dalej średnie wieloletnie
   (5 lat archiwum Open-Meteo) – aż do wyczerpania zapasu.
4. **Widełki** (wersja ostrożna / optymistyczna) z błędu dopasowania modelu.
   „Zamów do” = wersja ostrożna − czas dostawy − zapas bezpieczeństwa.

Model pogodowy włącza się po ok. 2 tygodniach wpisów (min. 4 okresy między dosypaniami).

## Opłaty

Zakładka **Opłaty**: faktury za media, stałe opłaty i inne wydatki.

- **Stałe opłaty** (domyślnie: prąd co miesiąc, woda i ścieki co 2 miesiące, telefony i internet co miesiąc – z fakturą; śmieci co miesiąc – stała kwota bez faktury). Rodzaje, częstotliwość i kwoty zmienisz przyciskiem ⋯.
- Opłata **z fakturą**: wpisujesz fakturę (kwota, termin). W miesiącu, w którym ma przyjść następna faktura (data ostatniej + okres), aplikacja przypomina, żeby ją wpisać; 5 dni po spodziewanej dacie – ostrzega.
- Opłata **bez faktury** (stała kwota): aplikacja sama pokazuje ją do zapłaty w każdym okresie (od miesiąca ustawienia kwoty) – wystarczy „Zapłacone”.
- **Inny wydatek**: dowolna nazwa i kwota.
- Dzwonek i pulpit przypominają o terminach (3 dni przed i po terminie).

## Uruchomienie na telefonie

Instalacja na ekranie głównym wymaga adresu **https**. Najprościej (za darmo):

- **Netlify Drop**: wejdź na https://app.netlify.com/drop i przeciągnij folder projektu.
- **GitHub Pages**: wrzuć pliki do repozytorium → Settings → Pages → branch `main`.

Potem otwórz adres na telefonie:
- **Android (Chrome)**: menu ⋮ → „Dodaj do ekranu głównego” / „Zainstaluj aplikację”,
- **iPhone (Safari)**: Udostępnij → „Do ekranu początkowego”.

Lokalnie na komputerze: `python -m http.server 8000` w folderze projektu → http://localhost:8000

## Ważne

- Dane są przypisane do przeglądarki i adresu strony. Zmiana adresu, wyczyszczenie danych
  przeglądarki lub odinstalowanie aplikacji je usuwa – **rób kopię zapasową** (zakładka Więcej).
- Po zmianie plików aplikacji podbij `VERSION` w [sw.js](sw.js).

## Pliki

| Plik | Co robi |
|---|---|
| [index.html](index.html), [styles.css](styles.css) | szkielet i wygląd (tryb jasny/ciemny) |
| [js/app.js](js/app.js) | ekrany, formularze, wykresy |
| [js/forecast.js](js/forecast.js) | stan magazynu, model zużycia, prognoza |
| [js/bills.js](js/bills.js) | opłaty: stałe opłaty, terminy, brakujące faktury |
| [js/weather.js](js/weather.js) | pogoda z Open-Meteo z buforem |
| [js/store.js](js/store.js) | zapis danych, kopia zapasowa |
| [sw.js](sw.js), [manifest.webmanifest](manifest.webmanifest) | działanie offline i instalacja |

## Chmura (Firebase)

Dane mogą być synchronizowane z Firestore: zakładka **Więcej → Konto i chmura** (e-mail + hasło, a poza iPhonem także konto Google).

- Konfiguracja projektu: [js/firebase-config.js](js/firebase-config.js) (`null` = tylko lokalnie).
- Reguły bezpieczeństwa: [firestore.rules](firestore.rules) – po każdej zmianie wklej je w konsoli Firebase (Firestore → Reguły).
- W Firebase muszą być włączone metody logowania Email/Password (i opcjonalnie Google), a adres aplikacji dodany w Authentication → Settings → Authorized domains.

## Piec (eModul)

Dane z pieca (poziom zasobnika, temperatury, stan) pobiera Cloudflare Worker [worker/emodul-proxy.js](worker/emodul-proxy.js) – opis zmiennych na początku pliku. Adres Workera: `piecUrl` w [js/firebase-config.js](js/firebase-config.js). Po zmianie kodu Workera wklej go ponownie w Cloudflare (Edit code → Deploy).
