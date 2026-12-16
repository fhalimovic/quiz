# Kvíz

Kahoot-style kvízová aplikácia. Hostiteľ premieta otázky, hráči odpovedajú
z telefónov cez 6-miestny kód alebo QR, po každej otázke sa zobrazí správna
odpoveď a rozpad, kto dal ktorú možnosť.

Hrá sa na dvoch obrazovkách: **projektor** vidí sála, **ovládanie** máš len ty.
Obe sú nepovinné v tom zmysle, že projektor zvládne celý kvíz aj sám.

## Spustenie

```
node server.js
```

alebo dvojklik na `start.bat`.

Server rovno naštartuje aj Cloudflare tunel (trvá to ~5 sekúnd) a vypíše všetko,
čo počas kvízu potrebuješ:

```
  ==================================================================
  Kvíz:       Pub Kvíz – HOROR (85 slidov)
  Kód hry:    440593
  Hráči:      https://nahodna-adresa.trycloudflare.com/j/440593
  Projektor:  http://localhost:3000/host.html
  Ovládanie:  http://localhost:3000/control.html
  Editor:     http://localhost:3000/admin
  Verejný link beží - hráči sa pripoja odkiaľkoľvek.
  ==================================================================
```

Odkaz pre hráčov je aj ako QR kód na obrazovke hostiteľa. Ak tunel nenabehne,
server beží ďalej a vypíše adresu v lokálnej sieti – kvíz sa dá odohrať aj tak,
len musia byť všetci na rovnakej wifi.

Pri prvom spustení sa vytvorí účet **`admin`** s heslom z
[src/config/config.js](src/config/config.js) (`admin.password`, teda `quiz`).
Potom už heslo žije v databáze ako hash a mení sa v appke – prepísanie configu
po tom nič nerobí. **Hneď si ho zmeň** v editore → *Používatelia* → pri svojom účte *Zmeniť heslo*.

## Používatelia

Každý účet vidí, edituje a spúšťa **len svoje kvízy**; admin vidí všetky a ako
jediný spravuje účty (*Editor kvízov → Používatelia*).

| | používateľ | admin |
|---|---|---|
| vlastné kvízy a história | áno | áno |
| kvízy sprístupnené iným účtom | áno | áno |
| cudzie kvízy a história | nie | áno |
| spustiť svoj kvíz do živej hry | áno | áno |
| ovládať hru, ktorú spustil niekto iný | nie | áno |
| zakladať účty, meniť heslá a roly | nie | áno |
| zapnúť verejný tunel | nie | áno |

Hrá sa **vždy jedna hra naraz** – appka má jeden kód a jednu obrazovku
hostiteľa. Kto si dá svoj kvíz ako aktívny, prevezme živú hru; dovtedy do nej
ostatní nevidia ani ju neovládajú.

Duplikovanie cudzieho kvízu (ako admin) vyrobí kópiu vo **tvojom** zozname,
originál zostáva nedotknutý. Keď účet zmažeš, jeho kvízy a história zostanú –
len bez vlastníka, takže ich vidí už len admin.

### Sprístupnenie kvízu inému účtu

V zozname kvízov je pri vlastných kvízoch tlačidlo **Sprístupniť**. Vyberieš
účet a úroveň:

| Úroveň | Vidí kvíz | Spustí ho | Upraví ho | Zmaže / sprístupní ďalej |
|---|---|---|---|---|
| Len spustiť | áno | áno | nie | nie |
| Spustiť aj upravovať | áno | áno | áno | nie |

Kvíz zostáva tvoj – **mazať a sprístupňovať ďalej môže len vlastník** (a admin).
Sprístupnený kvíz sa druhému zobrazí v zozname s odznakom a menom vlastníka;
pri úrovni „len spustiť" má namiesto *Editovať* tlačidlo *Pozrieť*.

Nie je to kópia: všetci pracujú nad tým istým kvízom, takže tvoja úprava je
hneď u všetkých. Keď zdieľanie odoberieš alebo účet zmažeš, prístup zmizne
okamžite.

**Živú hru vlastní ten, kto ju spustil**, nie majiteľ kvízu – inak by sprístupnený
kvíz nevedel odhostovať nikto iný než ty. Kým niekomu beží hra, ostatní ju
neovládajú ani nevidia jej otázky; admin áno.

## Čo je chránené heslom

Keď beží tunel, server je na internete, takže všetko okrem hráčskej časti je za
heslom:

| Otvorené pre hráčov | Za heslom |
|---|---|
| `/client.html`, `/j/<kód>`, `/login.html` | `/host.html`, `/control.html`, `/admin` |
| `/api/join-info` (kód a QR – majú byť verejné) | `/questions`, `/answers`, `/status`, `/api/results`, `/api/distribution` |
| pripojenie cez WebSocket ako hráč (s kódom hry) | ovládanie kvízu, `/debug`, `/media/*`, zapnutie tunela |

Dôležité je, že prihlásenie nechráni len stránku: **pripojiť sa cez WebSocket
ako `host` sa dá len s platnou session a len k vlastnej hre** (cookie sa overuje
pri handshaku). Bez toho by stačilo poznať adresu a ktokoľvek by vedel ovládať
kvíz. Rovnako je zamknutý `/questions`, ktorý vracia všetky správne odpovede.

Prihlásenie platí 12 hodín (`admin.sessionHours`). Keď session vyprší počas
kvízu, hostiteľ sa automaticky presmeruje na prihlásenie a po zadaní hesla
pokračuje tam, kde prestal – stav hry drží server. Zmazaný alebo degradovaný
účet stráca prístup okamžite, nečaká sa na vypršanie cookie.

## Ako sa hrá

1. Otvor **projektor** (`/host.html`) na obrazovke pre sálu. V lobby je kód hry a QR.
2. Hráči naskenujú QR (kód sa predvyplní) alebo otvoria link a kód napíšu.
3. **Spustiť kvíz** a potom:
   - `→` alebo medzerník = ďalší slide / odhaliť odpoveď
   - `←` = späť, `R` = zopakovať otázku, `J` = skok na slide
   - `Q` = ukázať/skryť kód a QR cez slide, `F` = celá obrazovka
   - `Ctrl +` / `Ctrl −` = väčšie / menšie písmo (pamätá si to)
4. Hore vpravo priebežne vidíš `3/5 odpovedali`; keď odpovedia všetci, rozsvieti sa to nazeleno.
5. Po odhalení sa na projektore aj na telefónoch ukáže graf, kto dal ktorú odpoveď.

Na telefóne je hore otázka a hneď pod ňou miesto na odpoveď, aby ho neprekryla
klávesnica. **Písaná odpoveď sa ukladá aj bez odoslania** – chvíľu po dopísaní
a pri odklepnutí poľa sa pošle to, čo je napísané, takže nikto nepríde o bod
preto, že zabudol stlačiť tlačidlo. Obrázky a zvuky sú len na projektore.

Všetko ostatné je v menu projektora, rozdelené podľa toho, čo robí: *Priebeh*,
*Hráči*, *Zobrazenie*, *Ďalšie obrazovky*, *Hra*.

## Druhá obrazovka: ovládanie

`/control.html` je obrazovka pre teba, nie pre sálu – ideálne na druhom monitore
alebo na tablete. Je na nej:

- hore **veľké tlačidlo na ďalší krok** (spustiť / odhaliť / ďalší slide), späť
  a zopakovať – prilepené, takže sú vždy na očiach,
- vedľa neho tri čísla, na ktoré sa pozeráš: **koľko ľudí odpovedalo**,
  **čas** a **koľká otázka z koľkých** (aj poradie v kole),
- veľkú kartu aktuálnej otázky: celé znenie, **správna odpoveď**, uznávané
  varianty, vysvetlenie, možnosti so zvýraznenou správnou a riadok „ďalej",
- pri zvukovej otázke **prehrať / pozastaviť / od začiatku** – zvuk hrá na
  projektore, ovládaš ho odtiaľto,
- **kto čo odpovedal**, s uznaním alebo neuznaním ešte počas otázky,
- rozbaľovaciu **predošlú písanú otázku** aj s odpoveďami, keď treba niečo
  dohodnotiť bez skákania späť,
- **Prehľad všetkých odpovedí** (klávesa `A`): každá otázka, každý hráč, filter
  podľa kola a hľadanie podľa mena či odpovede – presne na to, keď príde tím
  pýtať sa, či mu odpoveď uznalo. Uznať sa dá priamo tam.

Hráči (aj odpojenie), skóre a skok na slide sú v užšom stĺpci vľavo.

Kód a QR sa dajú kedykoľvek hodiť **na projektor** (*Nástroje → Ukázať kód a QR*,
alebo klávesa `Q`) – prekryjú slide, kým ich nevypneš. Na ovládaní ich
nepotrebuješ, tam stačí kód v hlavičke.

Keď je ovládanie pripojené, **slide „vyhodnotenie odpovedí" sa na projektor
nedostane** – sála vidí len čakaciu obrazovku a odpovede prechádzaš sám. Bez
ovládania sa vyhodnotenie zobrazí na projektore ako predtým, takže kvíz sa dá
odohrať aj na jednej obrazovke.

Vyhodnotenie ukazuje **len otázky s písanou odpoveďou** – výber z možností sa
hodnotí sám a nemá zmysel ho prechádzať.

Uznať sa dá aj odpoveď, ktorá nedorazila (hráč ju povedal nahlas) – riadok
„bez odpovede" má tiež prepínač.

## Nasadenie na server

Lokálne sa nič nemení - `node server.js` beží ako doteraz. Na serveri appka
beží v Dockeri a všetko, čo musí prežiť redeploy (databáza a nahraté obrázky),
je v jednom volume.

### Prvé nasadenie

Z Git Bash v priečinku projektu:

```
./deploy.sh --with-db
```

`--with-db` pošle aj kópiu tvojej lokálnej databázy, takže na serveri budeš mať
rovnaké kvízy ako tu (Decembrovica, Dano Drevo, …) aj s účtami a heslami. Robí
sa to len raz - ak na serveri už databáza je, skript ju nechá tak (prepísať sa
dá cez `--force-db`). Bez tohto prepínača server začne s prázdnou databázou
a kvízy by si musel nahrať cez *Importovať súbor*.

Ďalšie aktualizácie už len:

```
./deploy.sh
```

Skript zabalí projekt (bez `node_modules`, `.git` a lokálnej databázy), pošle
ho cez ssh do `~/kviz`, pri prvom behu vytvorí `.env` s **náhodným heslom
admina** (vypíše ho na konci), postaví image a spustí kontajner. Ten istý
príkaz slúži aj na každú ďalšiu aktualizáciu - dáta zostanú.

Iný server alebo port:

```
SERVER=user@1.2.3.4 QUIZ_PORT=8080 ./deploy.sh
```

Potrebuje len ssh prístup cez kľúč a Docker na serveri. Ak Docker chýba, skript
povie, čo nainštalovať.

### Po nasadení

| | |
|---|---|
| Hráči | `http://<server>:3000/` |
| Projektor | `http://<server>:3000/host.html` |
| Ovládanie | `http://<server>:3000/control.html` |
| Editor | `http://<server>:3000/admin` |

Ak sa stránka neotvorí zvonku, appka beží, ale port je zavretý na firewalle:

```
ssh user@server "sudo ufw allow 3000/tcp"
```

Prvé, čo sprav: prihlás sa heslom, ktoré vypísal skript, a zmeň si ho
v *Editor → Účty*. Heslo z `.env` platí len pri vytvorení účtu; neskoršia zmena
v `.env` už nič nerobí.

```
ssh user@server "cd kviz && docker compose logs -f"     # logy
ssh user@server "cd kviz && docker compose restart"     # reštart
```

### Doména a HTTPS

Kým domény niet, appka beží na IP a porte - `deploy.sh` to sám zapíše do
`PUBLIC_URL`, takže odkaz aj QR kód ukazujú na správnu adresu.

Keď doména smeruje na server, stačí:

```
./deploy.sh --domain kvizy-u-esport.online
```

Pred appku sa postaví **Caddy**, ktorý si sám vybaví Let's Encrypt certifikát
a prepne appku na https (`PUBLIC_URL`, `TRUST_PROXY`, `SECURE_COOKIES` nastaví
skript). WebSocket aj limit na nahrávanie sú v ňom už vyriešené.

Aby to vyšlo, musia platiť tri veci:

1. **DNS**: `A` záznam `kvizy-u-esport.online` → IP servera. Kým sa certifikát
   rieši, drž TTL nízko (300 s).
2. **Port 80 a 443 otvorené z internetu** - Let's Encrypt overuje doménu tak, že
   sa na server pripojí na port 80. Ak ich sieť zvonku blokuje, certifikát
   nevznikne.
3. **Firewall na serveri**: `sudo ufw allow 80,443/tcp`.

Ak porty zvonku otvoriť nejde, doména sa dá použiť aspoň bez certifikátu:

```
./deploy.sh --domain-http kvizy-u-esport.online
```

Appka pobeží na `http://kvizy-u-esport.online` (prehliadač ukáže „nezabezpečené",
inak funguje všetko vrátane QR kódu).

Vrátiť sa na prístup cez IP: v `~/kviz/.env` na serveri zmaž riadok
`COMPOSE_PROFILES=proxy`, uprav `PUBLIC_URL` a spusti `docker compose up -d`.

### Doména cez Cloudflare tunel

Keď sieť porty neotvorí, toto je cesta. Na serveri beží `cloudflared`, ktorý sa
**sám pripojí k Cloudflare** - spojenie ide zvnútra von. Cloudflare potom tým
istým spojením posiela návštevníkov dovnútra, takže **žiadny port sa neotvára**
a appka počúva len na `127.0.0.1`. Certifikát aj HTTPS rieši Cloudflare.

V Cloudflare (doména tam už musí byť aktívna, teda prepnuté nameservery):

1. **Zero Trust → Networks → Tunnels → Create a tunnel**, typ **Cloudflared**,
   názov napr. `kviz`.
2. Cloudflare ukáže príkaz s dlhým **tokenom** (`eyJhIjoi...`) - skopíruj token.
3. V tuneli **Public hostname → Add**:
   - Subdomain prázdne, Domain `kvizy-u-esport.online`
   - Type `HTTP`, URL `quiz:3000`
   - to isté ešte raz so subdoménou `www`, ak ju chceš
4. V **DNS** zmaž `A` záznamy pre doménu a `www` - tunel si vytvorí vlastné
   `CNAME` záznamy. `MX` a `TXT` (mail) nechaj tak, musia zostať **DNS only**.
5. Nasaď:

```
./deploy.sh --cf-tunnel kvizy-u-esport.online --token eyJhIjoi...
```

Skript pridá tunel ku kontajneru, prepne appku na https a **zavrie port 3000
pred sieťou**. Kontrola, či tunel drží:

```
ssh user@server "cd kviz && docker compose logs -f cloudflared"
```

### Doména cez Cloudflare s otvoreným portom

Ak správcovia povolia príchodzie spojenia z IP rozsahov Cloudflare, dá sa to aj
bez tunela: `A` záznam nechaj proxovaný (oranžový obláčik) a nasaď
`./deploy.sh --domain kvizy-u-esport.online`. Caddy si vybaví certifikát,
v Cloudflare prepni **SSL/TLS → Full (strict)**.

Pozor: proxovaný Cloudflare chodí na origin len na štandardné porty (80, 443,
8080, 2052, …), nie na 3000 - preto v tomto režime pred appkou beží Caddy na
80/443.

### Keď sa niečo pokazí

Port appky (3000) zostáva pri doméne dostupný aj priamo, takže
`http://<server>:3000` je **záložná adresa**, keby zlyhala doména alebo
certifikát. Hráčom stačí povedať ju namiesto QR kódu.

| problém | čo s tým, bez prístupu na server |
|---|---|
| doména neodpovedá | použi záložnú adresu `http://158.193.103.243:3000` |
| projektor zamrzol | F5 - stav hry drží server, kvíz pokračuje tam, kde bol |
| hráčovi nedorazila odpoveď | uznaj mu ju ručne v ovládaní (*Prehľad všetkých odpovedí*) |
| zlá otázka alebo odpoveď | oprav v editore `/admin`, prejaví sa hneď |
| appka spadla | kontajner sa reštartuje sám (`restart: unless-stopped`) |
| reštart servera | kontajner nabehne sám so systémom |

Pred akciou sa oplatí spustiť `./deploy.sh --check` - overí Docker, voľné porty,
miesto na disku aj to, či server vidí na internet, a nič pritom nemení.

### Čo potrebujeme od správcov siete

Doména môže byť vyriešená dvoma spôsobmi a od toho závisí, ako sa appka nasadí:

| spôsob | čo spravia oni | čo spustíme my |
|---|---|---|
| **A. otvoria porty** | povolia z internetu TCP 80 a 443 na IP servera | `./deploy.sh --domain kvizy-u-esport.online` (certifikát si vybaví Caddy) |
| **B. doménu dajú na svoju proxy** | ich proxy posiela `kvizy-u-esport.online` na `IP:3000` a rieši certifikát | `./deploy.sh --behind-proxy kvizy-u-esport.online` |

Pri variante B im treba povedať dve veci, inak kvíz nebude fungovať:

- proxy musí prepúšťať **WebSocket** (`Upgrade` a `Connection` hlavičky) - bez
  toho sa hráči nepripoja vôbec,
- **limit na veľkosť requestu aspoň 60 MB**, inak sa nedajú nahrávať obrázky.

Pri variante A stačí, že sú porty otvorené; o zvyšok sa postará Caddy. Port 80
musí byť otvorený aj tak - cezeň overuje Let's Encrypt doménu.

### Prístup na server neskôr (keď nie si na intraku)

SSH je zvonku zavreté, takže z domu sa na server nedostaneš a `deploy.sh` nemá
kadiaľ ísť. Rieši sa to **raz, kým si na intraku** - potom funguje odvšadiaľ.

Najjednoduchšie je Tailscale: server sa sám pripojí do tvojej privátnej siete
(spojenie ide zvnútra von, žiadny port sa neotvára) a odvtedy je pre teba
dostupný z hocikade.

```
ssh fhalimovic@158.193.103.243 'curl -fsSL https://tailscale.com/install.sh | sudo sh'
ssh fhalimovic@158.193.103.243 'sudo tailscale up --ssh'
```

Druhý príkaz vypíše odkaz - otvor ho v prehliadači a prihlás sa (Google alebo
GitHub, účet je zadarmo). Server sa objaví v zozname na
[login.tailscale.com](https://login.tailscale.com) aj s menom a adresou `100.x.y.z`.

To isté si nainštaluj aj na notebook ([tailscale.com/download](https://tailscale.com/download))
a odvtedy nasadzuješ odkiaľkoľvek:

```
SERVER=fhalimovic@100.x.y.z ./deploy.sh
```

Ak na serveri nemáš `sudo`, poproś správcov buď o inštaláciu Tailscale, alebo
o otvorenie portu 22 pre tvoju domácu IP adresu. Bez jedného z toho sa dá
nasadzovať len z intrakovej siete.

### Nastavenia (.env)

| premenná | čo robí |
|---|---|
| `ADMIN_USER`, `ADMIN_PASSWORD` | prvý účet, len pri prvom štarte s prázdnou databázou |
| `QUIZ_PORT` | port na serveri (v kontajneri je vždy 3000) |
| `PUBLIC_URL` | adresa, na ktorú ukazuje odkaz a QR kód |
| `COMPOSE_PROFILES` | `proxy` = Caddy s certifikátom, `tunnel` = Cloudflare tunel |
| `CF_TUNNEL_TOKEN` | token tunela z Cloudflare |
| `QUIZ_BIND` | `127.0.0.1` = appka nie je vidieť na sieti (beží za proxy) |
| `SITE_ADDRESS` | doména pre Caddy (`domena.sk` = https, `http://domena.sk` = bez certifikátu) |
| `TRUST_PROXY` | zapni za reverse proxy |
| `SECURE_COOKIES` | zapni na https |
| `QUIZ_NO_TUNNEL` | `1` = žiadny Cloudflare tunel (na serveri netreba) |
| `SESSION_HOURS` | ako dlho platí prihlásenie |
| `QUIZ_DATA_DIR` | kde je databáza a nahraté súbory (v Dockeri `/data`) |

### Zálohy

Všetko dôležité je v jednom volume:

```
ssh user@server "docker run --rm -v kviz_quiz-data:/data -v ~:/zaloha alpine     tar czf /zaloha/kviz-zaloha.tar.gz -C /data ."
```

### Bez Dockera

Ak sa Docker na server nedostane, je tam
[deploy/kviz.service](deploy/kviz.service) pre systemd - potrebuje Node 22.5+
a `npm ci --omit=dev` v priečinku projektu.

## Verejný link cez Cloudflare

Tunel sa spúšťa automaticky so serverom (`tunnel.autoStart: true` v configu).
Dá sa aj vypnúť a ovládať ručne – v menu hostiteľa → *Kód a QR na pripojenie* →
**Zapnúť / Vypnúť verejný link**. Pri vypnutí sa odkaz aj QR vrátia na adresu
v lokálnej sieti.

Quick tunnel je jednorazový a nepotrebuje Cloudflare účet. Každé spustenie
dostane **novú náhodnú adresu**, takže starý odkaz prestane platiť – hráčom
vždy ukáž aktuálny QR z obrazovky hostiteľa.

**Na rozdiel od ngroku nemá žiadnu medzistránku s varovaním**: hráč naskenuje
QR a padne rovno do kvízu, cez platný HTTPS certifikát.

Zapnutie tunela tlačidlom si pýta admin heslo, lebo vystavuje server na
internet. Automatické spustenie so serverom heslo nerieši.

Potrebuje `cloudflared` (už nainštalovaný cez
`winget install Cloudflare.cloudflared`). Appka ho hľadá na PATH aj
v `C:\Program Files (x86)\cloudflared\`, takže funguje aj v termináli, ktorý bol
otvorený už pred inštaláciou.

## Kvízy

Všetko je v SQLite databáze `data/quiz.db` (zabudované `node:sqlite`, žiadna
závislosť navyše). Pri prvom spustení sa do nej naimportujú zálohy z `quizzes/`:

- `quizzes/questions.json` → kvíz „Môj kvíz"
- `quizzes/questions.vseobecny.json` → kvíz „Všeobecný kvíz"
- `quizzes/answers.json` → odohraná hra v histórii

**Tieto súbory sa potom už nečítajú.** Kvízy sa editujú na `/admin`; pôvodné
JSON-y zostávajú v `quizzes/` len ako záloha. Ak chceš začať úplne odznova,
zmaž `data/quiz.db` a spusti server – migrácia prebehne znova.

V `data/` je všetko, čo vzniklo za behu: databáza a nahraté obrázky a zvuky
(`data/uploads/`). Je to jediný priečinok, ktorý sa oplatí zálohovať, a jediný,
ktorý deploy na server neprepisuje.

Testovať sa dá proti inej databáze a na inom porte, takže ostré kvízy a história
zostanú nedotknuté:

```
QUIZ_DATA_DIR=test-data PORT=3100 QUIZ_NO_TUNNEL=1 node server.js
```

V editore sa dá: vytvoriť/duplikovať/zmazať kvíz, preklikať a upraviť slidy,
**ťahaním zmeniť poradie**, importovať aj exportovať JSON (export je presne to
isté pole slidov ako `questions.json`, takže je spätne kompatibilný) a prepnúť,
ktorý kvíz je živý.

Formulár slidu je rozdelený na *Otázku*, *Odpovede*, *Médiá* a *Detaily*, aby
pridanie otázky bolo na jednu obrazovku. Čas na odpoveď je hneď pri type otázky,
nie schovaný v sekcii. Ukladanie je v lepkavej lište hore
(alebo `Ctrl + S`) – netreba kvôli nemu skrolovať.

Pod *Nástrojmi* je kontrola chýb, export a **miešanie**: otázky v aktuálnom kole,
otázky v celom kvíze, alebo možnosti pri každej otázke. Tituly kôl, vyhodnotenia
a výsledky zostávajú na mieste; pri možnostiach ostáva správna odpoveď správna.

Ak kvíz práve beží, editor sa pred uložením spýta – odpovede sú uložené podľa
poradia slidov, takže prehádzanie počas hry by ich popletlo.

### Vzhľad kvízu

Karta **Vzhľad** mení, ako kvíz vyzerá na projektore aj na telefónoch: farebná
schéma, zvýrazňovacia farba, písmo, veľkosť písma, veľké písmená v nadpisoch,
počet stĺpcov a štýl možností, zaoblenie rohov a či ukazovať odpočet a číslo
slidu. Vedľa je živý náhľad.

Vzhľad je uložený **pri kvíze**, takže každý kvíz môže vyzerať inak a mení ho
ten, kto smie kvíz upravovať. Uloženie sa prejaví okamžite aj na už otvorených
telefónoch.

### Typy slidov

| `type` | čo to je |
|--------|----------|
| `title` | nadpis; ak obsahuje „kolo" alebo „vlna", slidy za ním patria do toho kola |
| `question` | otázka |
| `check_answers` | prejdenie odpovedí, `scope`: `round` alebo `final` |
| `results` | rebríček |

### Typy otázok (`question_type`)

| `question_type` | možnosti | obrázok | zvuk |
|-----------------|----------|---------|------|
| `multiple_choice` | povinné | – | – |
| `text` | nie | – | – |
| `image` | povinné | povinný | – |
| `image_text` | nie | povinný | – |
| `silhouette_image` | nepovinné | povinný | – |
| `audio` | povinné | – | povinný |

`silhouette_image` ukáže upravený obrázok a po odhalení ho vymení za
`reveal_image`. Bez možností hráči odpoveď píšu.

### Uznávanie odpovedí

Písané odpovede sa porovnávajú bez ohľadu na veľkosť písmen, diakritiku
a prebytočné medzery – „CINA" prejde na „Čína". Ďalšie varianty sa dajú pridať
do `accepted_answers`:

```json
{
  "type": "question",
  "question": "Ktorá krajina ako prvá používala papierové peniaze?",
  "question_type": "text",
  "correct_answer": "Čína",
  "accepted_answers": ["China"],
  "time_limit": 30
}
```

V editore je tlačidlo **🪄 Uznaj aj → uznávané odpovede**, ktoré prejde kvíz
a z vysvetlení typu „Uznaj aj: China" doplní `accepted_answers` automaticky.
Hostiteľ vie odpoveď aj tak kedykoľvek prepnúť ručne v *Vyhodnotení odpovedí*.

## QR kód

QR kóduje krátky odkaz `/j/<kód>`, ktorý presmeruje na stránku hráča
s predvyplneným kódom. Krátka adresa = menej modulov = väčšie štvorčeky, čo sa
z projektora skenuje podstatne lepšie.

## Obrázky a zvuky

V editore je pri obrázku aj zvuku **Nahrať súbor** (alebo sa dá súbor rovno
pretiahnuť myšou). Nahraté súbory idú do dátového priečinka (`uploads/`),
takže fungujú aj na serveri a redeploy ich nezmaže. Berie png, jpg, gif, webp,
mp3, wav, ogg a m4a; typ sa kontroluje podľa obsahu súboru, nie podľa prípony,
a SVG sa neprijíma (vie v sebe niesť skript).

Okrem toho appka ponúka, čo je v `img/` (servuje sa na `/img`),
`Frontend/media/images` a `Frontend/media/audio`. Funguje aj plná `https://`
adresa.

## Čo je kde

```
server.js                      spustenie, Express + WebSocket na jednom porte
deploy.sh                      nasadenie na server (jeden príkaz)
Dockerfile, docker-compose.yml ako appka beží na serveri
deploy/                        vzory pre proxy (Caddy, nginx) a systemd
data/                          databáza a nahraté súbory - nekomituje sa
quizzes/                       pôvodné JSON kvízy (zálohy, vzor pre import)
img/                           obrázky ku kvízom
tools/export-db.js             kópia databázy na prenos na server
src/config/config.js           port, admin heslo, nastavenia tunela
src/services/Database.js       SQLite: kvízy, hry, hráči, odpovede, migrácia
src/services/QuizService.js    priebeh kvízu, stav hry, rozpad odpovedí
src/services/WebSocketHandler.js  pripojenia, pripojenie kódom, príkazy hostiteľa
src/services/TunnelService.js  Cloudflare quick tunnel
src/services/AuthService.js    účty, heslá, session a prístupové pravidlá
src/services/MediaService.js   hľadanie a overovanie médií
src/utils/slideSchema.js       tvar kvízu + validácia (používa ju editor aj import)
src/utils/themeSchema.js       vzhľad kvízu + normalizácia hodnôt
Frontend/host.html             projektor
Frontend/control.html          ovládanie pre hostiteľa (druhý monitor)
Frontend/client.html           telefón hráča
Frontend/admin.html            editor kvízov a vzhľadu
Frontend/login.html            prihlásenie k hostiteľovi a editoru
Frontend/styles.css            dizajn systém pre všetky obrazovky
```

## Poznámka k stavu hry

Stav behu (ktorý slide, či je odhalené, kto odpovedal) drží server v databáze,
nie prehliadač. Preto F5 na hostiteľovi aj na telefóne pokračuje presne tam,
kde kvíz bol, a počty pripojených a odpovedajúcich sa berú vždy zo servera –
nepočítajú sa z jednotlivých správ, ktoré sa môžu stratiť.
