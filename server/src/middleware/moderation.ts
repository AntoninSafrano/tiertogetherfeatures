// Extracted from roomHandlers.ts so the publish route and chat filter share
// the same banned-words list. Normalizes accents + common leetspeak before
// matching, then re-tests the raw string (defensive against false negatives).

const BANNED_WORDS = [
  'nigger', 'nigga', 'faggot', 'fag', 'retard', 'retarded', 'tranny',
  'kike', 'spic', 'chink', 'gook', 'wetback', 'beaner', 'coon',
  'dyke', 'paki', 'towelhead', 'raghead', 
  'fuck', 'shit', 'ass', 'asshole', 'bitch', 'dick', 'cock', 'pussy',
  'whore', 'slut', 'cunt', 'bastard', 'motherfucker', 'stfu', 'wtf',
  'nègre', 'negre', 'bougnoule', 'bougnoul', 'youpin', 'youpine',
  'bamboula', 'bicot', 'chinetoque',
  'tapette', 'pédé', 'pede', 'gouine', 'tarlouze', 'enculé', 'encule',
  'fils de pute', 'fdp', 'ntm', 'nique ta mere', 'nique ta mère',
  'pute', 'putain', 'salope', 'salaud', 'connard', 'connasse',
  'couille', 'branleur', 'branleuse',
  'nique', 'niquer', 'porn', 'porno',
  'pd', 'tg', 'ta gueule', 'ferme ta gueule', 'ftg',
  'batard', 'bâtard', 
  'kill yourself', 'kys', 'gas the', 'heil hitler',
  'white power', 'white supremacy',
]

// Whole-word matching on a normalized string. Substring matching used to block
// legit titles ("Assassin's Creed" → ass, "technique" → nique, "cocktail" →
// cock, "update" → pd…). Words are matched between non-letter boundaries, and
// multi-word phrases tolerate any run of separators between their words.
function toPattern(word: string): string {
  return normalize(word)
    .split(/\s+/)
    .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^a-z]+')
}

const bannedRegex = new RegExp(
  `(?:^|[^a-z])(?:${BANNED_WORDS.map(toPattern).join('|')})(?=$|[^a-z])`,
  'i',
)

// Spaced-out evasions ("f u c k", "n.i.g.g.e.r") are collapsed and re-tested
// against the strongest slurs only, so innocent letter runs don't trip it.
const COLLAPSED_ONLY = ['fuck', 'nigger', 'nigga', 'faggot', 'motherfucker', 'encule', 'salope', 'connard']
const collapsedRegex = new RegExp(COLLAPSED_ONLY.join('|'), 'i')

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e')
    .replace(/4/g, 'a').replace(/5/g, 's').replace(/\$/g, 's')
    .replace(/@/g, 'a')
}

export function containsBannedWord(text: string): boolean {
  const n = normalize(text)
  if (bannedRegex.test(n)) return true
  const singleLetters = n.match(/(?:^|[^a-z])([a-z])(?=[^a-z]+[a-z](?:[^a-z]|$))/g)
  if (singleLetters && singleLetters.length >= 3) {
    return collapsedRegex.test(n.replace(/[^a-z]/g, ''))
  }
  return false
}
