<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import NavBar from '@/components/NavBar.vue'

type LegalTab = 'mentions' | 'privacy' | 'cgu'
const route = useRoute()
const router = useRouter()
const fromQuery = (): LegalTab => (['mentions', 'privacy', 'cgu'].includes(String(route.query.tab)) ? route.query.tab : 'mentions') as LegalTab
// ?tab=privacy deep-links straight to the right section (cookie banner, profile)
const activeTab = ref<LegalTab>(fromQuery())
watch(activeTab, (tab) => router.replace({ query: tab === 'mentions' ? {} : { tab } }))
watch(() => route.query.tab, () => { activeTab.value = fromQuery() })

const tabs = [
  { key: 'mentions' as const, label: 'Mentions légales' },
  { key: 'privacy' as const, label: 'Politique de confidentialité' },
  { key: 'cgu' as const, label: 'CGU' },
]
</script>

<template>
  <div class="min-h-screen bg-background">
    <NavBar />

    <main class="mx-auto max-w-3xl px-4 sm:px-10 py-8">
      <h1 class="text-2xl sm:text-3xl font-bold text-foreground mb-6">Informations légales</h1>

      <!-- Tabs -->
      <div class="flex gap-1 mb-8 border-b border-border pb-px">
        <button
          v-for="tab in tabs"
          :key="tab.key"
          :class="[
            'px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px',
            activeTab === tab.key
              ? 'border-primary text-primary'
              : 'border-transparent text-foreground-muted hover:text-foreground',
          ]"
          @click="activeTab = tab.key"
        >
          {{ tab.label }}
        </button>
      </div>

      <!-- Mentions légales -->
      <div v-if="activeTab === 'mentions'" class="space-y-6 text-sm text-foreground-muted leading-relaxed">
        <section>
          <h2 class="text-lg font-bold text-foreground mb-3">Mentions légales</h2>
          <div class="rounded-xl border border-border bg-surface p-5 space-y-4">
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-1">Nom du site</h3>
              <p>TierTogether</p>
            </div>
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-1">Éditeur et directeur de la publication</h3>
              <p>
                Site édité à titre non professionnel par un particulier. Conformément à l'article 6, III, 2 de la loi
                n° 2004-575 du 21 juin 2004 (LCEN), ses coordonnées ont été communiquées à l'hébergeur.
                Contact : <a href="mailto:support@tiertogether.fr" class="text-primary hover:underline">support@tiertogether.fr</a>
              </p>
            </div>
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-1">URL</h3>
              <p>
                <a href="https://tiertogether.fr" class="text-primary hover:underline">https://tiertogether.fr</a>
              </p>
            </div>
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-1">Hébergeur</h3>
              <p>Hostinger International Ltd.</p>
              <p>61 Lordou Vironos st., 6023 Larnaca, Chypre</p>
              <p>
                <a href="https://www.hostinger.fr" class="text-primary hover:underline">https://www.hostinger.fr</a>
              </p>
            </div>
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-1">Contact</h3>
              <p>
                <a href="mailto:support@tiertogether.fr" class="text-primary hover:underline">support@tiertogether.fr</a>
              </p>
            </div>
          </div>
        </section>
      </div>

      <!-- Politique de confidentialité -->
      <div v-if="activeTab === 'privacy'" class="space-y-6 text-sm text-foreground-muted leading-relaxed">
        <section>
          <h2 class="text-lg font-bold text-foreground mb-1">Politique de confidentialité</h2>
          <p class="mb-3 text-xs text-foreground-subtle">Dernière mise à jour : 9 décembre 2026</p>
          <div class="rounded-xl border border-border bg-surface p-5 space-y-5">
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Responsable du traitement</h3>
              <p>
                L'éditeur de TierTogether (voir l'onglet Mentions légales), joignable à
                <a href="mailto:support@tiertogether.fr" class="text-primary hover:underline">support@tiertogether.fr</a>.
              </p>
            </div>
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Ce que nous collectons, et pourquoi</h3>
              <ul class="list-disc pl-5 space-y-1.5">
                <li><strong class="text-foreground">Compte</strong> : adresse e-mail, pseudo, avatar, mot de passe chiffré (bcrypt) ou identifiant Google. But : te connecter et afficher ton nom sur tes listes. Base légale : exécution du service (art. 6.1.b RGPD).</li>
                <li><strong class="text-foreground">Contenus</strong> : tes tier lists, images importées, votes et signalements. But : faire fonctionner le site. Base légale : exécution du service.</li>
                <li><strong class="text-foreground">Jouer sans compte</strong> : le pseudo d'invité et l'historique de tes rooms restent dans ton navigateur (stockage local), pas sur nos serveurs.</li>
                <li><strong class="text-foreground">Chat des rooms</strong> : les messages sont diffusés en direct aux participants et <em>ne sont pas enregistrés</em>.</li>
                <li><strong class="text-foreground">Sécurité</strong> : adresse IP traitée en mémoire pour limiter les abus (tentatives de connexion, spam). Base légale : intérêt légitime (art. 6.1.f).</li>
                <li><strong class="text-foreground">Mesure d'audience</strong> : Umami, hébergé sur notre propre serveur, sans cookie et sans donnée permettant de t'identifier (pages vues, pays, type d'appareil). Base légale : intérêt légitime ; exemptée de consentement selon les recommandations de la CNIL.</li>
              </ul>
            </div>
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Cookies et stockage local</h3>
              <p>
                Un seul cookie : <code class="text-foreground">token</code>, strictement nécessaire à la connexion (httpOnly, 7 jours).
                Le stockage local du navigateur garde tes préférences (langue, pseudo d'invité, rooms récentes, bandeau d'information).
                Aucun cookie publicitaire ni traceur tiers.
              </p>
            </div>
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Durées de conservation</h3>
              <ul class="list-disc pl-5 space-y-1.5">
                <li>Compte et contenus : tant que le compte existe ; effacés dès sa suppression.</li>
                <li>Codes de vérification et de réinitialisation : 24 h et 1 h maximum.</li>
                <li>Données de sécurité (IP) : quelques minutes, en mémoire uniquement.</li>
                <li>Signalements : conservés pour l'historique de modération, anonymisés si leur auteur supprime son compte.</li>
              </ul>
            </div>
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Destinataires et sous-traitants</h3>
              <ul class="list-disc pl-5 space-y-1.5">
                <li>Hostinger (serveur VPS situé dans l'Union européenne) : hébergement du site et de la base de données.</li>
                <li>Resend : envoi des e-mails de vérification et de réinitialisation uniquement.</li>
                <li>Cloudinary : stockage des images que tu importes.</li>
                <li>Google : uniquement si tu choisis « Continuer avec Google ».</li>
                <li>Twitch : uniquement si l'hôte d'une room connecte son chat Twitch (lecture des messages publics de la chaîne).</li>
              </ul>
              <p class="mt-2">Certains de ces prestataires peuvent traiter des données hors UE ; ces transferts sont encadrés par les clauses contractuelles types de la Commission européenne ou le Data Privacy Framework. Nous ne vendons aucune donnée.</p>
            </div>
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Tes droits</h3>
              <p>
                Tu disposes des droits d'accès, de rectification, d'effacement, de limitation, d'opposition et de portabilité.
                Depuis ton <router-link to="/me" class="text-primary hover:underline">profil</router-link>, tu peux à tout moment
                <strong class="text-foreground">télécharger tes données</strong> (fichier JSON) et <strong class="text-foreground">supprimer ton compte</strong>.
                Pour toute autre demande : <a href="mailto:support@tiertogether.fr" class="text-primary hover:underline">support@tiertogether.fr</a> (réponse sous un mois).
                Tu peux aussi saisir la CNIL (<a href="https://www.cnil.fr/fr/plaintes" class="text-primary hover:underline" rel="noopener" target="_blank">cnil.fr/plaintes</a>).
              </p>
            </div>
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Mineurs</h3>
              <p>Le site est utilisable sans compte. Pour créer un compte, les moins de 15 ans doivent avoir l'accord d'un parent.</p>
            </div>
          </div>
        </section>
      </div>

      <!-- CGU -->
      <div v-if="activeTab === 'cgu'" class="space-y-6 text-sm text-foreground-muted leading-relaxed">
        <section>
          <h2 class="text-lg font-bold text-foreground mb-3">Conditions Générales d'Utilisation</h2>
          <div class="rounded-xl border border-border bg-surface p-5 space-y-5">
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Objet</h3>
              <p>
                Les présentes Conditions Générales d'Utilisation (CGU) régissent l'accès et l'utilisation du site
                TierTogether, accessible à l'adresse
                <a href="https://tiertogether.fr" class="text-primary hover:underline">https://tiertogether.fr</a>.
                En utilisant le site, vous acceptez les présentes conditions sans réserve.
              </p>
            </div>

            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Service</h3>
              <p>
                TierTogether est un service gratuit permettant de créer des tier lists collaboratives en temps réel.
                Le service est fourni « en l'état », sans garantie de disponibilité, de performance ou de pérennité.
              </p>
            </div>

            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Responsabilité de l'utilisateur</h3>
              <p>
                L'utilisateur est seul responsable du contenu qu'il publie sur la plateforme (titres, images, messages
                de chat). Tout contenu illégal, diffamatoire, discriminatoire, pornographique ou portant atteinte aux
                droits de tiers est strictement interdit.
              </p>
            </div>

            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Modération et suspension</h3>
              <p>
                Nous nous réservons le droit de supprimer tout contenu contraire aux présentes CGU et de suspendre ou
                supprimer tout compte utilisateur en cas de violation, sans préavis ni indemnité.
              </p>
            </div>

            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Propriété intellectuelle</h3>
              <p>
                Les contenus créés par les utilisateurs (tier lists, images importées) restent la propriété de leurs
                auteurs respectifs. Le code source et le design du site sont la propriété de TierTogether.
              </p>
            </div>

            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Images et droits des tiers</h3>
              <p>
                N'importe que des images que tu as le droit d'utiliser. En publiant une tier list, tu autorises
                TierTogether à l'afficher publiquement et à la proposer comme modèle aux autres utilisateurs, tant
                qu'elle reste publiée. Tu peux la dépublier ou la supprimer à tout moment.
              </p>
            </div>
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Signaler un contenu</h3>
              <p>
                Chaque tier list publique a un bouton « Signaler ». Tu peux aussi écrire à
                <a href="mailto:support@tiertogether.fr" class="text-primary hover:underline">support@tiertogether.fr</a>
                en précisant l'adresse de la page et le motif. Les contenus manifestement illicites sont retirés
                rapidement après signalement.
              </p>
            </div>
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Droit applicable</h3>
              <p>Les présentes CGU sont soumises au droit français.</p>
            </div>
            <div>
              <h3 class="text-sm font-semibold text-foreground mb-2">Modification des CGU</h3>
              <p>
                Nous nous réservons le droit de modifier les présentes CGU à tout moment. Les modifications prendront
                effet dès leur publication sur le site. Il appartient à l'utilisateur de consulter régulièrement
                cette page.
              </p>
            </div>
          </div>
        </section>
      </div>

      <!-- Footer -->
      <footer class="border-t border-border mt-12 py-6 text-center text-xs text-foreground-subtle">
        <div class="flex flex-wrap items-center justify-center gap-x-4">
          <a href="mailto:support@tiertogether.fr" class="inline-block py-2 hover:text-foreground transition-colors">Contact</a>
          <span>&middot;</span>
          <span>&copy; 2026 TierTogether</span>
        </div>
      </footer>
    </main>
  </div>
</template>
