# Application FMPA – Caserne (Netlify + Supabase)

Saisie des FMPA sur téléphone via QR code, plus un espace chef de centre avec export Excel.

- **Agents** : scan du QR code → choix de l'équipe → pour chaque agent : ✅ Présent / ❌ Absent / 📝 Autre.
  Pour un agent présent : Garde, Astreinte ou Autre, et si besoin les heures d'intervention. Chaque FMPA a un nom, des heures de début/fin et un ou plusieurs formateurs.
  Les renforts d'autres équipes s'ajoutent avec le menu déroulant.
- **Chef de centre** : `https://VOTRE-SITE.netlify.app/admin.html` + mot de passe → séances, export Excel, gestion du personnel, QR codes à imprimer.
- **Suivi annuel / retards** (bouton « 📅 Suivi annuel » dans l'espace chef de centre, page `suivi.html`) :
  - **Programme** : un thème de FMPA par mois et par équipe (colonne « Toutes les équipes » pour mettre le même thème partout).
  - **Équipes** : pour chaque mois, la FMPA programmée a-t-elle été faite (date), est-elle en retard ou à faire ?
  - **Agents** : tableau agent × mois (✔ faite, ✖ en retard, ⏳ à faire ce mois-ci) avec le nombre de retards. Un agent absent peut rattraper en étant noté présent à une FMPA du même thème avec une autre équipe.
  - Sur la page de saisie, le thème programmé du mois est proposé automatiquement : gardez ce nom pour que la FMPA soit reconnue.

---

## 1. Créer la base Supabase (5 min)
1. Créez un compte sur https://supabase.com, puis **New project**.
   - Choisissez un **mot de passe de base de données** et notez-le.
   - Région : **Paris (eu-west-3)**.
2. Une fois le projet prêt, cliquez sur **Connect** (en haut de la page).
3. Choisissez **Transaction pooler** et copiez l'adresse (URI). Elle ressemble à :
   `postgresql://postgres.abcd1234:[YOUR-PASSWORD]@aws-0-eu-west-3.pooler.supabase.com:6543/postgres`
4. Remplacez `[YOUR-PASSWORD]` par votre mot de passe de base de données.
   ⚠️ S'il contient des caractères spéciaux (`@ # / ? %`…), choisissez plutôt un mot de passe avec seulement des lettres et des chiffres.

Pas besoin de créer les tables : l'application les crée toute seule au premier lancement
(avec 4 équipes « Équipe 1 » à « Équipe 4 », que vous pourrez renommer).

## 2. Mettre le code sur GitHub
1. Créez un compte sur https://github.com, puis un **nouveau dépôt privé** (ex. `fmpa`).
2. **Add file → Upload files** : glissez tout le contenu de ce dossier
   (sauf `node_modules` s'il existe), puis **Commit changes**.

## 3. Déployer sur Netlify
1. Sur https://app.netlify.com : **Add new site → Import an existing project → GitHub** → choisissez le dépôt `fmpa`.
2. Ne touchez pas aux réglages de build (ils sont dans `netlify.toml`), puis cliquez sur **Deploy**.
3. Allez dans **Site configuration → Environment variables → Add a variable** et ajoutez :
   | Clé | Valeur |
   |---|---|
   | `DATABASE_URL` | l'adresse Supabase de l'étape 1 |
   | `ADMIN_PASSWORD` | le mot de passe du chef de centre |
4. **Deploys → Trigger deploy → Deploy site** pour prendre en compte les variables.
5. Ouvrez `https://VOTRE-SITE.netlify.app/admin.html` et connectez-vous.
   Onglet **Personnel** pour saisir ou importer les agents, puis onglet **QR codes** → Imprimer.

> Option : dans Netlify, **Domain management** permet de choisir une adresse plus parlante
> (ex. `fmpa-caserne-xxx.netlify.app`). Faites-le **avant** d'imprimer les QR codes.

## Variables
| Variable | Rôle |
|---|---|
| `DATABASE_URL` | Connexion à la base Supabase (obligatoire) |
| `ADMIN_PASSWORD` | Mot de passe chef de centre (**par défaut `pompiers` : à changer**) |
| `PUBLIC_URL` | (facultatif) Adresse à mettre dans les QR codes si vous utilisez votre propre domaine |

Changer `ADMIN_PASSWORD` déconnecte automatiquement toutes les sessions ouvertes.

## Envoi automatique de la fiche par mail
À chaque FMPA enregistrée, un mail est envoyé à **yann.mespoulhes@sdis01.fr** avec le résumé et la **fiche de présence en PDF** en pièce jointe.
Dans l'espace chef de centre, chaque séance a aussi les boutons **📄 PDF** et **📧 Renvoyer par mail**.

Pour l'activer, ajoutez ces variables sur Netlify (**Site configuration → Environment variables**), puis redéployez (**Deploys → Trigger deploy**) :

| Variable | Exemple | Rôle |
|---|---|---|
| `SMTP_HOST` | `smtp.gmail.com` | serveur d'envoi |
| `SMTP_PORT` | `587` | port (587 ou 465) |
| `SMTP_USER` | `fmpa.chatillon@gmail.com` | adresse qui envoie |
| `SMTP_PASS` | mot de passe d'application | mot de passe SMTP |
| `MAIL_TO` | `yann.mespoulhes@sdis01.fr` | facultatif : destinataire(s), séparés par des virgules |
| `MAIL_FROM` | `FMPA Châtillon <fmpa.chatillon@gmail.com>` | facultatif : expéditeur affiché |

Avec Gmail : activez la validation en deux étapes sur le compte, puis créez un **mot de passe d'application**
(https://myaccount.google.com/apppasswords) et mettez-le dans `SMTP_PASS` (pas le mot de passe normal du compte).
`/api/diagnostic` indique si l'envoi de mail est configuré. Si l'envoi échoue, la FMPA est quand même enregistrée.

## Données et sauvegarde
Les données sont dans Supabase (**Table Editor** : tables `equipes`, `agents`, `fmpa`).
L'accès par l'API publique de Supabase est bloqué (RLS activé) : seule l'application peut lire les données.
Pensez à faire un export Excel complet de temps en temps (filtre « Du » vide).
⚠️ Sur l'offre gratuite, Supabase met en pause un projet inutilisé pendant 7 jours : il suffit de le relancer
depuis le tableau de bord Supabase (les données sont conservées).

## Tester sur un ordinateur (facultatif)
```bash
npm install
DATABASE_URL="postgresql://..." ADMIN_PASSWORD="test" npm start
```
puis http://localhost:3000
