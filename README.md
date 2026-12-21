# Lista mea pentru Feeder

Extensie locală experimentală pentru Chrome și Edge: salvează postările vizibile de la profilurile LinkedIn selectate și le afișează într-un panou în pagina Feeder.

## Instalare

1. Deschide `chrome://extensions` în Chrome sau `edge://extensions` în Edge.
2. Activează **Developer mode / Mod dezvoltator**.
3. Apasă **Load unpacked / Încărcați extensia despachetată** și selectează acest folder (`apps/linkedin-feeder`).
4. Fixează extensia în bara browserului și apasă pe pictograma ei.
5. Introdu numele și linkul complet `https://www.linkedin.com/in/.../` pentru fiecare persoană.
6. Deschide LinkedIn în același browser, autentifică-te, apoi deschide profilul persoanei și secțiunea sa Activitate → Postări. Derulează: extensia încearcă să recunoască postările afișate.
7. Deschide sau reîncarcă `https://feeder.co/reader` și apasă butonul **LinkedIn** din dreapta jos.

## Verificare automată

Extensia verifică aproximativ o dată pe oră, cât timp Firefox și extensia sunt active. Deschide pe rând file inactive pentru profilurile alese și le închide după ce recunoaște postările sau după aproximativ 30 de secunde. Dacă selectezi o filă deschisă de extensie, aceasta rămâne deschisă. Poți dezactiva verificarea automată sau porni una imediat din meniul extensiei, prin **Verifică acum**. O pagină care nu încarcă postări sau cere autentificare este raportată ca neconfirmată, nu ca succes.

## Limite

- Este un panou adăugat local de extensie în pagina Feeder, nu un feed nativ Feeder. Nu se sincronizează cu aplicația mobilă Feeder sau cu alte browsere.
- Nu garantează că recunoaște toate postările: LinkedIn își poate schimba interfața. Preia postări încărcate pe pagina de activitate, cu link și text detectabile; nu derulează automat pentru postări mai vechi și nu extrage imagini.
- Postările sunt salvate local în stocarea extensiei (maximum 500), inclusiv conținutul vizibil. Eliminarea extensiei șterge datele stocate. Ștergerea unei persoane ascunde postările ei, dar nu șterge automat copiile salvate; postările pot fi eliminate individual din panou. O postare eliminată poate reapărea dacă este încă vizibilă pe LinkedIn.
- Extensia nu cere parola și nu trimite date către un server propriu. Browserul are acces la pagina LinkedIn și folosește sesiunea existentă.
- LinkedIn interzice extensiile care extrag date sau automatizează activități pe site; folosirea poate atrage restricții de cont. Consultă https://www.linkedin.com/help/linkedin/answer/a1341543.
- Fluxul automat nu a fost încă verificat end-to-end pe un cont LinkedIn real. Fiind instalată temporar în Firefox, extensia trebuie reîncărcată după închiderea browserului.
