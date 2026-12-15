# Entwicklungs- und Prüfungsablauf (MOTHER & ME Theme)

Repo: `mudzhiri/georgia_import_drogerie_mother_me_ella-6-7-6-theme-source`  
Theme-Root = Repository-Root (Shopify Online Store 2.0 / Ella).

Vereinbarter Pfad:

`feature/…` oder `fix/…` → **dev** → (**nur auf ausdrückliche Anweisung**) **live**

GitHub-Default-Branch: **`live`** (geschützt: kein Löschen, kein Force-Push).

### Push-Regel (streng)

- **Standard: nur nach `dev` pushen/mergen.**
- **Nach `live` nur, wenn der Nutzer das ausdrücklich sagt** („push to live“, „auf live“, „release“).
- „Push“ / „fertig“ / „merge“ allein = **nur `dev`**, nie automatisch auch `live`.

## Begriffe (nicht vermischen)

| Schritt | Bedeutung |
| --- | --- |
| Git-Push | Code landet auf einem Remote-Branch |
| Merge | Branch wird in `dev` / `live` übernommen |
| Deployment | Theme erscheint im Shopify-Admin (Shopify↔GitHub bzw. `shopify theme push`) |
| Geprüfte Shopansicht | Preview-/Live-URL im Browser tatsächlich angeschaut |

Ein grüner CI-Lauf ersetzt keine Shopansicht bei UI-Änderungen.

## Dauerhafte Branches

- **dev** — Integrations-/Draft-Stand; fertige Arbeit landet hier zuerst
- **live** — freigegebener Liveshop-Stand (GitHub default)

`test` und `prod` sind entfernt — nicht neu anlegen.

Shopify kann über die Theme-GitHub-Anbindung Commits (`shopify[bot]`) auf den verbundenen Branch schreiben. Vor Merges diese Sync-Commits prüfen; Einstellungen (`config/settings_data.json` u. Ä.) nicht pauschal überschreiben.

## Commits & Pushes = wiederherstellbare Zustände

**Jeder Commit und jeder Push muss so kommentiert sein, dass der Stand später gefunden und wiederhergestellt werden kann.** Ohne klare Message ist der Commit wertlos für Rollback.

### Pflichtinhalt jeder Commit-Message

1. **Problem / Aufgabe** — warum dieser Commit (was war falsch / was sollte passieren)
2. **Seite / Section / Snippet** — z. B. `/cart`, `main-cart`, Header `mm-logo-mark`, Footer `mm-footer`
3. **Veränderung** — was genau geändert wurde (Verhalten, Copy, Layout, Dateien)
4. **Zustand / Erkennungsmerkmal** — ein Satz, woran man diesen Stand wiedererkennt (z. B. „Header-Logo: SVG MOTHER AND ME wie Footer“)

Prefix: `feat:` / `fix:` / `refactor:` / `docs:` / `merge:`.

Kurzformen wie `fix cart`, `update styles`, `wip` sind **verboten**.

Beispiel:

```
fix: restore plain MOTHER AND ME header wordmark

Problem / Aufgabe: Special & amp in header looked wrong; match footer.

Seite / Section / Snippet: snippets/mm-logo-mark.liquid, assets/mm-logo-mark.css;
sections/mm-footer.liquid fallback SVG

Veränderung: Replace PNG+amp lockup with footer-style Georgia SVG
“MOTHER AND ME” + apricot rule; footer fallback same spelling.

Zustand: Header + Footer zeigen SVG-Wortmark „MOTHER AND ME“.
```

### Merge-Commits

Auch Merges beschreiben Ziel und Inhalt (nicht nur `merge branch`):

```
merge: MOTHER AND ME header wordmark onto live

Release the footer-matching SVG logo to live so storefront matches draft.
```

### Nach jedem Push (Agent / Entwickler)

Kurz melden:

- Branch + Commit-Hash (kurz)
- Was dieser Stand ist (1 Satz Zustand)
- Wohin gepusht (`dev` / `live` / Feature-Branch)
- Wie zurück: `git log --oneline` → Hash finden → siehe unten

## Zustand finden und wiederherstellen

```bash
# Verlauf ansehen (Suche in Messages)
git log --oneline --grep='logo' origin/live
git log --oneline origin/live -20

# Einzelnen Stand ansehen
git show <hash> --stat

# Branch auf alten Stand setzen (nur Feature-Branch; nie force auf live)
git checkout -b restore/logo-vorher <hash>

# Oder Dateien aus altem Commit holen
git checkout <hash> -- snippets/mm-logo-mark.liquid assets/mm-logo-mark.css
```

`live` ist gegen Force-Push geschützt: Wiederherstellen = neuer Commit/Branch, der den alten Inhalt zurückbringt — History nicht überschreiben.

## Beispiel: Feature-Arbeit

1. `git fetch origin && git checkout -b feature/product-filters origin/dev`
2. Nur themenrelevante Dateien; Commits wie oben
3. Diff prüfen; bei UI Desktop + Mobile
4. `git push -u origin HEAD`
5. PR nach **`dev`** (nur echte Tests ankreuzen)
6. CI: Theme Check + Validate theme JSON
7. Merge nach **`dev`** (Standard-Ende)
8. Feature-Branch löschen
9. **`live` nur nach ausdrücklicher Anweisung** des Nutzers

## Beispiel: Hotfix

1. `git fetch origin && git checkout -b hotfix/cart-button origin/live`
2. Nur Livefehler; detailliert committen
3. Nach **`live` nur wenn der Nutzer „live“ ausdrücklich verlangt**; sonst zuerst `dev`, Live-Freigabe separat
4. Nach Live-Fix denselben Stand nach **`dev`** zurückführen

## CI (GitHub Actions)

Workflow: `.github/workflows/pr-checks.yml`  
Bei PRs: Theme Check + Validate theme JSON. Kein Auto-Publish.

## Branch-Schutz

Ruleset **Protect live**: Restrict deletions + Block force pushes. Details: `docs/BRANCH_PROTECTION.md`.

## Pakete / Build

Kein `package.json`. Prüfungen = Theme Check + JSON. Deployment über Shopify-Anbindung.
