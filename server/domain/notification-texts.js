// What a notification says, in the language of its reader: a notification is kept as its kind and its
// values — the application, the plan, the API, the message… —, and written when it is read, or sent by
// email, in the language of the person (the last one they used, the default one of the portal otherwise).
// A notification of before, kept without its values, reads as it was written.
//
// Each kind writes its title and its body from its values; a value missing is left out. A message a
// producer or a consumer wrote is theirs, in their words.

const day = (d, lang) => {
  if (!d) return '';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return String(d);
  return date.toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
};
const list = (xs) => (Array.isArray(xs) ? xs.filter(Boolean).join(', ') : xs || '');
const at = (v) => (v.application ? `${v.application} — ` : '');
const plural = (n, one, many) => (Number(n) > 1 ? many : one);

// what a measure of a quota or a budget is called (usage-warnings.js), and its amounts
const MEASURES = {
  en: {
    'calls.day': 'daily quota of calls',
    'calls.month': 'monthly quota of calls',
    'ai.tokens': 'AI budget in tokens',
    'ai.usd': 'AI budget in dollars',
    'tools.day': 'daily quota of tool calls',
    'tools.month': 'monthly quota of tool calls',
    'events.published.day': 'daily quota of events published',
    'events.published.month': 'monthly quota of events published',
    'events.consumed.day': 'daily quota of events consumed',
    'events.consumed.month': 'monthly quota of events consumed',
  },
  fr: {
    'calls.day': 'quota d’appels du jour',
    'calls.month': 'quota d’appels du mois',
    'ai.tokens': 'budget IA en tokens',
    'ai.usd': 'budget IA en dollars',
    'tools.day': 'quota d’appels d’outils du jour',
    'tools.month': 'quota d’appels d’outils du mois',
    'events.published.day': 'quota d’events publiés du jour',
    'events.published.month': 'quota d’events publiés du mois',
    'events.consumed.day': 'quota d’events consommés du jour',
    'events.consumed.month': 'quota d’events consommés du mois',
  },
};
const measure = (v, lang) => MEASURES[lang][v.measure] || v.measure;
const amount = (v, x, lang) =>
  v.measure === 'ai.usd' ? (lang === 'fr' ? `${Number(x).toFixed(2).replace('.', ',')} $` : `$${Number(x).toFixed(2)}`) : Number(x).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-GB');

const en = {
  // ---- the subscriptions, told to their consumers
  'subscription.grant': (v) => ({
    title: `${at(v)}${v.plan} of ${v.api}: ${v.status === 'pending_payment' ? 'granted, to pay' : v.status === 'pending' ? 'granted, to review' : 'granted'}`,
    body: v.note || '',
  }),
  'subscription.accept': (v) => ({ title: `${at(v)}${v.plan}: ${v.status === 'pending_payment' ? 'accepted, to pay' : 'accepted'}`, body: v.message || '' }),
  'subscription.reject': (v) => ({ title: `${at(v)}${v.plan}: rejected`, body: v.message || '' }),
  'subscription.step': (v) => ({ title: `${at(v)}${v.plan}: ${v.step} accepted`, body: `It now waits for ${v.next}.${v.message ? ` ${v.message}` : ''}` }),
  'subscription.suspend': (v) => ({ title: `${at(v)}${v.plan}: suspended`, body: v.message || '' }),
  'subscription.resume': (v) => ({ title: `${at(v)}${v.plan}: resumed`, body: v.message || '' }),
  'subscription.close': (v) => ({ title: `${at(v)}${v.plan}: closed`, body: v.message || '' }),
  'subscription.expire': (v) => ({ title: `${at(v)}${v.plan}: expired`, body: 'Its keys no longer work.' }),
  'subscription.ending': (v) => ({ title: v.date ? `${at(v)}${v.plan}: ends on ${day(v.date, 'en')}` : `${at(v)}${v.plan}: no end date any more`, body: '' }),
  'subscription.expiring': (v) => ({
    title: `${at(v)}${v.plan}: ends on ${day(v.date, 'en')}`,
    body: `In ${v.days} ${plural(v.days, 'day', 'days')}, its keys stop working.${v.renewable ? ` It can be renewed from the portal${v.opens_at ? ` from ${day(v.opens_at, 'en')}` : ''}.` : ''}`,
  }),
  // ---- told before it counts (usage-warnings.js)
  'credential.expiring': (v) => ({ title: `${at(v)}${v.plan}: key ${v.client_id} expires on ${day(v.date, 'en')}`, body: `In ${v.days} ${plural(v.days, 'day', 'days')}, it stops working.` }),
  'credential.rotating': (v) =>
    v.stage === 'eve'
      ? { title: `${at(v)}${v.plan}: the secret of key ${v.client_id} changes tomorrow`, body: `The current secret stops working around ${day(v.date, 'en')}: call with the new one, given beside it.` }
      : { title: `${at(v)}${v.plan}: the secret of key ${v.client_id} changes`, body: `A new secret is ready, beside the current one. The current one works until around ${day(v.date, 'en')}: switch before.` },
  'subscription.quota': (v) => ({
    title: Number(v.percent) >= 100 ? `${at(v)}${v.plan}: its ${measure(v, 'en')} is spent` : `${at(v)}${v.plan}: ${v.percent}% of its ${measure(v, 'en')} spent`,
    body: `${amount(v, v.used, 'en')} of ${amount(v, v.limit, 'en')}.${v.date ? ` It starts again on ${day(v.date, 'en')}.` : ''}`,
  }),
  'subscription.renew': (v) => ({ title: `${at(v)}${v.plan}: renewed until ${day(v.date, 'en')}`, body: v.late ? 'Its keys work again.' : 'No day lost: the new term starts at the end of the current one.' }),
  'subscription.renew.payment': (v) => ({ title: `${at(v)}${v.plan}: renewal accepted, pay to complete it`, body: v.message || '' }),
  'subscription.renew.decline': (v) => ({ title: `${at(v)}${v.plan}: renewal declined`, body: v.message || '' }),
  'subscription.payment': (v) => ({ title: `${at(v)}${v.plan}: paid`, body: 'Its keys work.' }),
  'subscription.payment.suspended': (v) => ({ title: `${at(v)}${v.plan}: suspended for want of payment`, body: v.message || 'Its keys work again once it is paid.' }),
  'subscription.payment.resumed': (v) => ({ title: `${at(v)}${v.plan}: paid again, resumed`, body: '' }),
  'subscription.payment.canceled': (v) => ({ title: `${at(v)}${v.plan}: its payment was cancelled`, body: '' }),
  'subscription.transfer': (v) => ({ title: `${at(v)}moved to ${v.to_plan}`, body: `Your key does not change.${list(v.reasons) ? ` Accepted changes: ${list(v.reasons)}.` : ''}` }),
  'subscription.transfer.payment': (v) => ({ title: `${at(v)}move to ${v.to_plan}: pay to complete it`, body: 'Your subscription stays on its plan until the payment is done.' }),
  'subscription.transfer.consent': (v) => ({ title: `${at(v)}move to ${v.to_plan} needs your agreement`, body: list(v.reasons) ? `The new plan brings ${list(v.reasons)}.` : '' }),
  'subscription.transfer.decline': (v) => ({ title: v.by === 'consumer' ? `${v.api ? `${v.api} — ` : ''}${v.application}: move to ${v.to_plan} declined by the consumer` : `${at(v)}move to ${v.to_plan} declined`, body: v.message || '' }),
  // ---- the subscriptions, told to the team of their API
  'subscription.request': (v) => ({ title: `${v.api} — ${v.application} asks for ${v.plan}`, body: v.usage || '' }),
  'subscription.step.failed': (v) => ({ title: `${v.api} — ${v.application}, ${v.plan}: ${v.step} failed`, body: `${v.error}. Run the step again, or decide in its place.` }),
  'subscription.renew.request': (v) => ({ title: `${v.api} — ${v.application} asks to renew ${v.plan}`, body: v.date ? `Until ${day(v.date, 'en')} if it is renewed now.` : '' }),
  'subscription.transfer.request': (v) => ({ title: `${v.api} — ${v.application} asks to move from ${v.from_plan} to ${v.to_plan}`, body: '' }),
  // ---- the APIs
  'api.announcement': (v) => ({ title: `${v.api} — ${v.title}`, body: v.excerpt || '' }),
  'api.deprecated': (v) => ({ title: `${v.api} is deprecated`, body: 'It is still served, and closed to new subscriptions: move to a newer version.' }),
  'api.archived': (v) => ({ title: `${v.api} is archived`, body: 'It is no longer served: its calls are refused.' }),
  'pin.behind': (v) => ({ title: `${v.label === 'resource' ? 'Shared resource' : 'Policy group'} ${v.name} v${v.number} published`, body: `${list(v.apis)} ${plural((v.apis || []).length, 'pins', 'pin')} an older version: upgrade from its page.` }),
  // ---- messages
  'message.received': (v) => ({ title: `${v.person} — ${v.conversation}`, body: v.excerpt || '' }),
  'message.reply': (v) => ({ title: `${v.conversation}: an answer`, body: v.excerpt || '' }),
  // ---- joining the portal
  'membership.request': (v) => ({ title: `${v.person} asks to join the portal`, body: v.motivation || v.email || '' }),
  'membership.step': (v) => ({ title: `Your request to join ${v.workspace}: ${v.step} accepted`, body: `It now waits for ${v.next}.${v.message ? ` ${v.message}` : ''}` }),
  'membership.step.failed': (v) => ({ title: `${v.person} asks to join the portal: ${v.step} failed`, body: `${v.error}. Run the step again, or decide in its place.` }),
  'membership.change': (v) => ({ title: `${v.person} changed the answers of their request to join`, body: v.restarted ? 'The review of their request starts over at its first step.' : 'Their request waits for the review, as before.' }),
  'membership.accept': (v) => ({ title: `Welcome to the portal of ${v.workspace}`, body: v.message || 'Your request to join was accepted: you can now create applications and subscribe to the APIs.' }),
  'membership.reject': (v) => ({
    title: `Your request to join the portal of ${v.workspace} was declined`,
    body: [v.message, !v.never && v.retry_at ? `You can ask again from ${day(v.retry_at, 'en')}.` : ''].filter(Boolean).join(' '),
  }),
  // ---- teams
  'team.invite': (v) => ({ title: `${v.by} invites you to the team ${v.team}`, body: `Accept or decline the invitation in Teams: it is valid for ${v.days} days.` }),
  'team.join': (v) => ({ title: `${v.person} joined the team ${v.team}`, body: v.email || '' }),
  'team.invite.decline': (v) => ({ title: `${v.person} declined the invitation to the team ${v.team}`, body: v.email || '' }),
  'team.member.remove': (v) => ({ title: `You are no longer a member of the team ${v.team}`, body: 'Its applications and their keys are not yours any more.' }),
  'team.owner': (v) => ({ title: `You are an owner of the team ${v.team}`, body: `${v.person}, its last owner, left: you manage it now — its members, their roles, who sees its secrets.` }),
  'team.leave': (v) => ({ title: `${v.person} left the team ${v.team}`, body: v.email || '' }),
  'application.move': (v) => ({ title: v.here ? `${v.application} moved here from ${v.from}` : `${v.application} moved to ${v.to}`, body: `By ${v.by}: its subscriptions and their keys go with it.` }),
  // an api given to another team (here: told to the team that takes it), or to none: its administrators answer
  'api.move': (v) => {
    const by = v.accepted ? `Handed over, accepted by ${v.by}` : `By ${v.by}`;
    const what = `${v.versions > 1 ? `its ${v.versions} versions, ` : ''}its requests to review and the conversations about it go with it.`;
    return {
      title: !v.to ? `${v.api} has no team any more` : v.here ? (v.from ? `${v.api} moved here from ${v.from}` : `${v.api} moved here`) : `${v.api} moved to ${v.to}`,
      body: v.to ? `${by}: ${what}` : `${by}: the administrators of the workspace answer its requests and its conversations now.`,
    };
  },
  'api.transfer.request': (v) => ({ title: `${v.api} handed over to ${v.to}${v.from ? ` by ${v.from}` : ''}`, body: `${v.by} asks: ${v.message || 'accept it or decline it, on its page.'}` }),
  'api.transfer.decline': (v) => ({ title: `${v.to} declined ${v.api}`, body: v.message ? `${v.by}: ${v.message}` : `By ${v.by}: it stays yours.` }),
  // ---- access on request
  'access.request': (v) => ({
    title: v.kind === 'subscription' ? `${v.api} — ${v.team} asks for ${v.plan} for ${v.application}` : `${v.api} — ${v.team} asks for the access${v.plan ? ` to ${v.plan}` : ''}`,
    body: v.message || '',
  }),
  'access.accept': (v) => ({
    title: v.kind === 'subscription' ? `${v.api} — ${v.plan}: granted to ${v.application}` : `${v.api}: ${v.team} has the access${v.plan ? ` to ${v.plan}` : ''}`,
    body: v.answer || (v.kind === 'subscription' ? 'Its subscription is made.' : 'Its applications can subscribe now.'),
  }),
  'access.reject': (v) => ({ title: `${v.api}: the request of ${v.team}${v.plan ? ` for ${v.plan}` : ''} was declined`, body: v.answer || '' }),
  // ---- webhooks
  'webhook.failing': (v) => ({ title: `Webhook ${v.webhook}: a delivery failed`, body: `${v.error}, after ${v.attempts} attempt(s). The deliveries are kept ${v.keep_days} days: replay them once the endpoint answers.` }),
  'webhook.disabled': (v) => ({ title: `Webhook ${v.webhook} turned off`, body: `${v.reason}. Its events are kept: turn it on again once its endpoint answers, and replay what failed.` }),
};

const fr = {
  'subscription.grant': (v) => ({
    title: `${at(v)}${v.plan} de ${v.api} : ${v.status === 'pending_payment' ? 'attribuée, à payer' : v.status === 'pending' ? 'attribuée, à valider' : 'attribuée'}`,
    body: v.note || '',
  }),
  'subscription.accept': (v) => ({ title: `${at(v)}${v.plan} : ${v.status === 'pending_payment' ? 'acceptée, à payer' : 'acceptée'}`, body: v.message || '' }),
  'subscription.reject': (v) => ({ title: `${at(v)}${v.plan} : refusée`, body: v.message || '' }),
  'subscription.step': (v) => ({ title: `${at(v)}${v.plan} : ${v.step} a accepté`, body: `Elle attend maintenant ${v.next}.${v.message ? ` ${v.message}` : ''}` }),
  'subscription.suspend': (v) => ({ title: `${at(v)}${v.plan} : suspendue`, body: v.message || '' }),
  'subscription.resume': (v) => ({ title: `${at(v)}${v.plan} : reprise`, body: v.message || '' }),
  'subscription.close': (v) => ({ title: `${at(v)}${v.plan} : close`, body: v.message || '' }),
  'subscription.expire': (v) => ({ title: `${at(v)}${v.plan} : expirée`, body: 'Ses clés ne fonctionnent plus.' }),
  'subscription.ending': (v) => ({ title: v.date ? `${at(v)}${v.plan} : se termine le ${day(v.date, 'fr')}` : `${at(v)}${v.plan} : plus de date de fin`, body: '' }),
  'subscription.expiring': (v) => ({
    title: `${at(v)}${v.plan} : se termine le ${day(v.date, 'fr')}`,
    body: `Dans ${v.days} ${plural(v.days, 'jour', 'jours')}, ses clés cessent de fonctionner.${v.renewable ? ` Elle se renouvelle depuis le portail${v.opens_at ? ` à partir du ${day(v.opens_at, 'fr')}` : ''}.` : ''}`,
  }),
  'credential.expiring': (v) => ({ title: `${at(v)}${v.plan} : la clé ${v.client_id} expire le ${day(v.date, 'fr')}`, body: `Dans ${v.days} ${plural(v.days, 'jour', 'jours')}, elle cesse de fonctionner.` }),
  'credential.rotating': (v) =>
    v.stage === 'eve'
      ? { title: `${at(v)}${v.plan} : le secret de la clé ${v.client_id} change demain`, body: `Le secret actuel cesse de fonctionner vers le ${day(v.date, 'fr')} : appelez avec le nouveau, donné à côté.` }
      : { title: `${at(v)}${v.plan} : le secret de la clé ${v.client_id} change`, body: `Un nouveau secret est prêt, à côté de l’actuel. L’actuel fonctionne jusque vers le ${day(v.date, 'fr')} : passez au nouveau avant.` },
  'subscription.quota': (v) => ({
    title: Number(v.percent) >= 100 ? `${at(v)}${v.plan} : son ${measure(v, 'fr')} est épuisé` : `${at(v)}${v.plan} : ${v.percent} % de son ${measure(v, 'fr')} consommés`,
    body: `${amount(v, v.used, 'fr')} sur ${amount(v, v.limit, 'fr')}.${v.date ? ` Il repart le ${day(v.date, 'fr')}.` : ''}`,
  }),
  'subscription.renew': (v) => ({ title: `${at(v)}${v.plan} : renouvelée jusqu’au ${day(v.date, 'fr')}`, body: v.late ? 'Ses clés fonctionnent à nouveau.' : 'Aucun jour perdu : la nouvelle période commence à la fin de l’actuelle.' }),
  'subscription.renew.payment': (v) => ({ title: `${at(v)}${v.plan} : renouvellement accepté, payez pour le terminer`, body: v.message || '' }),
  'subscription.renew.decline': (v) => ({ title: `${at(v)}${v.plan} : renouvellement refusé`, body: v.message || '' }),
  'subscription.payment': (v) => ({ title: `${at(v)}${v.plan} : payée`, body: 'Ses clés fonctionnent.' }),
  'subscription.payment.suspended': (v) => ({ title: `${at(v)}${v.plan} : suspendue faute de paiement`, body: v.message || 'Ses clés fonctionnent à nouveau une fois payée.' }),
  'subscription.payment.resumed': (v) => ({ title: `${at(v)}${v.plan} : payée à nouveau, reprise`, body: '' }),
  'subscription.payment.canceled': (v) => ({ title: `${at(v)}${v.plan} : son paiement a été annulé`, body: '' }),
  'subscription.transfer': (v) => ({ title: `${at(v)}passée au plan ${v.to_plan}`, body: `Votre clé ne change pas.${list(v.reasons) ? ` Changements acceptés : ${list(v.reasons)}.` : ''}` }),
  'subscription.transfer.payment': (v) => ({ title: `${at(v)}passage au plan ${v.to_plan} : payez pour le terminer`, body: 'Votre souscription reste sur son plan jusqu’au paiement.' }),
  'subscription.transfer.consent': (v) => ({ title: `${at(v)}le passage au plan ${v.to_plan} attend votre accord`, body: list(v.reasons) ? `Le nouveau plan apporte ${list(v.reasons)}.` : '' }),
  'subscription.transfer.decline': (v) => ({ title: v.by === 'consumer' ? `${v.api ? `${v.api} — ` : ''}${v.application} : passage au plan ${v.to_plan} refusé par le consommateur` : `${at(v)}passage au plan ${v.to_plan} refusé`, body: v.message || '' }),
  'subscription.request': (v) => ({ title: `${v.api} — ${v.application} demande ${v.plan}`, body: v.usage || '' }),
  'subscription.step.failed': (v) => ({ title: `${v.api} — ${v.application}, ${v.plan} : ${v.step} a échoué`, body: `${v.error}. Relancez l’étape, ou décidez à sa place.` }),
  'subscription.renew.request': (v) => ({ title: `${v.api} — ${v.application} demande à renouveler ${v.plan}`, body: v.date ? `Jusqu’au ${day(v.date, 'fr')} si elle est renouvelée maintenant.` : '' }),
  'subscription.transfer.request': (v) => ({ title: `${v.api} — ${v.application} demande à passer de ${v.from_plan} à ${v.to_plan}`, body: '' }),
  'api.announcement': (v) => ({ title: `${v.api} — ${v.title}`, body: v.excerpt || '' }),
  'api.deprecated': (v) => ({ title: `${v.api} est dépréciée`, body: 'Elle est toujours servie, et fermée aux nouvelles souscriptions : passez à une version plus récente.' }),
  'api.archived': (v) => ({ title: `${v.api} est archivée`, body: 'Elle n’est plus servie : ses appels sont refusés.' }),
  'pin.behind': (v) => ({ title: `${v.label === 'resource' ? 'Ressource partagée' : 'Groupe de policies'} ${v.name} v${v.number} publié${v.label === 'resource' ? 'e' : ''}`, body: `${list(v.apis)} ${plural((v.apis || []).length, 'épingle', 'épinglent')} une version plus ancienne : mettez à jour depuis sa page.` }),
  'message.received': (v) => ({ title: `${v.person} — ${v.conversation}`, body: v.excerpt || '' }),
  'message.reply': (v) => ({ title: `${v.conversation} : une réponse`, body: v.excerpt || '' }),
  'membership.request': (v) => ({ title: `${v.person} demande à rejoindre le portail`, body: v.motivation || v.email || '' }),
  'membership.step': (v) => ({ title: `Votre demande pour rejoindre ${v.workspace} : ${v.step} a accepté`, body: `Elle attend maintenant ${v.next}.${v.message ? ` ${v.message}` : ''}` }),
  'membership.step.failed': (v) => ({ title: `${v.person} demande à rejoindre le portail : ${v.step} a échoué`, body: `${v.error}. Relancez l’étape, ou décidez à sa place.` }),
  'membership.change': (v) => ({ title: `${v.person} a modifié les réponses de sa demande d’adhésion`, body: v.restarted ? 'La revue de sa demande reprend à sa première étape.' : 'Sa demande attend la revue, comme avant.' }),
  'membership.accept': (v) => ({ title: `Bienvenue sur le portail de ${v.workspace}`, body: v.message || 'Votre demande a été acceptée : vous pouvez créer des applications et souscrire aux API.' }),
  'membership.reject': (v) => ({
    title: `Votre demande pour rejoindre le portail de ${v.workspace} a été refusée`,
    body: [v.message, !v.never && v.retry_at ? `Vous pouvez la refaire à partir du ${day(v.retry_at, 'fr')}.` : ''].filter(Boolean).join(' '),
  }),
  'team.invite': (v) => ({ title: `${v.by} vous invite dans l’équipe ${v.team}`, body: `Acceptez ou refusez l’invitation dans Équipes : elle est valable ${v.days} jours.` }),
  'team.join': (v) => ({ title: `${v.person} a rejoint l’équipe ${v.team}`, body: v.email || '' }),
  'team.invite.decline': (v) => ({ title: `${v.person} a refusé l’invitation dans l’équipe ${v.team}`, body: v.email || '' }),
  'team.member.remove': (v) => ({ title: `Vous n’êtes plus membre de l’équipe ${v.team}`, body: 'Ses applications et leurs clés ne sont plus les vôtres.' }),
  'team.owner': (v) => ({ title: `Vous êtes propriétaire de l’équipe ${v.team}`, body: `${v.person}, son dernier propriétaire, est parti : vous la gérez désormais — ses membres, leurs rôles, qui voit ses secrets.` }),
  'team.leave': (v) => ({ title: `${v.person} a quitté l’équipe ${v.team}`, body: v.email || '' }),
  'application.move': (v) => ({ title: v.here ? `${v.application} est arrivée ici depuis ${v.from}` : `${v.application} est partie dans ${v.to}`, body: `Par ${v.by} : ses souscriptions et leurs clés la suivent.` }),
  'api.move': (v) => {
    const by = v.accepted ? `Transférée, acceptée par ${v.by}` : `Par ${v.by}`;
    const what = `${v.versions > 1 ? `ses ${v.versions} versions, ` : ''}ses demandes à examiner et les conversations à son sujet la suivent.`;
    return {
      title: !v.to ? `${v.api} n’a plus d’équipe` : v.here ? (v.from ? `${v.api} est arrivée ici depuis ${v.from}` : `${v.api} est arrivée ici`) : `${v.api} est partie dans ${v.to}`,
      body: v.to ? `${by} : ${what}` : `${by} : les administrateurs du workspace répondent désormais à ses demandes et à ses conversations.`,
    };
  },
  'api.transfer.request': (v) => ({ title: `${v.api} transférée à ${v.to}${v.from ? ` par ${v.from}` : ''}`, body: `${v.by} demande : ${v.message || 'acceptez-la ou refusez-la, sur sa page.'}` }),
  'api.transfer.decline': (v) => ({ title: `${v.to} a refusé ${v.api}`, body: v.message ? `${v.by} : ${v.message}` : `Par ${v.by} : elle reste la vôtre.` }),
  'access.request': (v) => ({
    title: v.kind === 'subscription' ? `${v.api} — ${v.team} demande ${v.plan} pour ${v.application}` : `${v.api} — ${v.team} demande l’accès${v.plan ? ` à ${v.plan}` : ''}`,
    body: v.message || '',
  }),
  'access.accept': (v) => ({
    title: v.kind === 'subscription' ? `${v.api} — ${v.plan} : attribué à ${v.application}` : `${v.api} : ${v.team} a l’accès${v.plan ? ` à ${v.plan}` : ''}`,
    body: v.answer || (v.kind === 'subscription' ? 'Sa souscription est faite.' : 'Ses applications peuvent souscrire.'),
  }),
  'access.reject': (v) => ({ title: `${v.api} : la demande de ${v.team}${v.plan ? ` pour ${v.plan}` : ''} a été refusée`, body: v.answer || '' }),
  'webhook.failing': (v) => ({ title: `Webhook ${v.webhook} : une livraison a échoué`, body: `${v.error}, après ${v.attempts} tentative(s). Les livraisons sont gardées ${v.keep_days} jours : rejouez-les une fois que le point d’arrivée répond.` }),
  'webhook.disabled': (v) => ({ title: `Webhook ${v.webhook} désactivé`, body: `${v.reason}. Ses événements sont gardés : réactivez-le une fois que son point d’arrivée répond, et rejouez ce qui a échoué.` }),
};

const TEXTS = { en, fr };
export const NOTIFICATION_LANGUAGES = Object.keys(TEXTS);
export const KINDS = Object.keys(en);

export const langOf = (lang) => (TEXTS[String(lang || '').slice(0, 2).toLowerCase()] ? String(lang).slice(0, 2).toLowerCase() : 'en');

// what a notification of a kind says with its values, in a language: null for a kind without a text
export function writeNotification(kind, values, lang = 'en') {
  const fn = TEXTS[langOf(lang)][kind] || en[kind];
  if (!fn || !values) return null;
  try {
    const out = fn(values);
    return { title: String(out.title || '').trim(), body: String(out.body || '').trim() };
  } catch {
    return null;
  }
}

// a notification as its reader reads it: written in their language from its values, as written otherwise
export function inLanguage(n, lang) {
  if (!n?.values) return n;
  const w = writeNotification(n.kind, n.values, lang);
  return w ? { ...n, title: w.title, body: w.body } : n;
}

// the words around a notification sent by email: where it is dealt with, why it is received
export const EMAIL_WORDS = {
  en: { open: 'Open', portal: (ws) => `the developer portal of ${ws}`, console: (ws) => `the API management console, workspace ${ws}`, because: (where) => `You receive this email as a member of ${where}.` },
  fr: { open: 'Ouvrir', portal: (ws) => `du portail développeur de ${ws}`, console: (ws) => `de la console d’API management, workspace ${ws}`, because: (where) => `Vous recevez cet email en tant que membre ${where}.` },
};
