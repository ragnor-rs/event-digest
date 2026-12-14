import { ReasoningEffort } from '../domain/interfaces';

export const DEFAULT_CONFIG = {
  maxGroupMessages: 200,
  maxChannelMessages: 100,
  skipOnlineEvents: true,
  writeDebugFiles: false,
  verboseLogging: false,
  // On by default: measured on 48 messages step 6 had written off as
  // "no date/time found", 47 name a date and only omit the hour, so keeping them
  // is nearly all the recall this step was losing. The cost is that a time-less
  // event cannot be checked against weeklyTimeslots and so bypasses that filter.
  includeEventsWithoutTime: true,
  // On by default: aggregator channels repost the same announcement, and a
  // duplicate in the digest is always a defect.
  deduplicateEvents: true,
  // On by default: the afisha channels publish a day's or a weekend's events as
  // one post, and detection discards those by design — one message, one event is
  // what every later step assumes. Measured on one run, ~11% of the messages
  // reaching detection are roundup-shaped, and they are where concert listings
  // live, so discarding them silently cost the digest most of its live music.
  splitEventDigests: true,
  // Empty by default: the location step still runs, so the digest gains a venue
  // line without anyone having to declare which city they live in.
  locationFilter: [] as string[],
  // On by default: plenty of announcements assume the city, and dropping them
  // costs more than the occasional out-of-town event it would have caught.
  includeEventsWithoutLocation: true,
  minEventDetectionConfidence: 0.7,
  minEventClassificationConfidence: 0.7,
  minLocationConfidence: 0.7,
  minInterestConfidence: 0.75,
  // Small, like eventDescriptionBatchSize and for the same reason: a digest post
  // is long and its answer is longer still — every event in it comes back in full.
  digestSplittingBatchSize: 3,
  eventDetectionBatchSize: 16,
  eventClassificationBatchSize: 16,
  scheduleExtractionBatchSize: 16,
  locationExtractionBatchSize: 16,
  eventDescriptionBatchSize: 3,
  sendEventsBatchSize: 5,

  // 'low' keeps reasoning tokens from eating the completion budget on steps that
  // emit one output block per input message. Per-step overrides are unset by default.
  reasoningEffort: 'low' as ReasoningEffort,

  eventMessageCues: {
    ru: [
      'сентябр',
      'сегодня',
      'часов',
      'завтра',
      'послезавтра',
      'январ',
      'феврал',
      'март',
      'апрел',
      'мая',
      'июн',
      'июл',
      'август',
      'октябр',
      'ноябр',
      'декабр',
      'понедельник',
      'вторник',
      'сред',
      'четверг',
      'пятниц',
      'суббот',
      'воскресень',
    ],
    en: [
      'january',
      'february',
      'march',
      'april',
      'may',
      'june',
      'july',
      'august',
      'september',
      'october',
      'november',
      'december',
      'tonight',
      'tomorrow',
      'today',
      'monday',
      'tuesday',
      'wednesday',
      'thursday',
      'friday',
      'saturday',
      'sunday',
    ],
  },

  digestSplittingPrompt: `Some of these messages are DIGESTS: one post listing several different events (a day's or a weekend's programme, an afisha roundup, a club lineup). Split each digest into one self-contained announcement per event.

Messages:
{{MESSAGES}}

For each numbered message, decide:

SINGLE — the message announces ONE event, or no event at all. This includes an event that lists several sessions, a multi-day schedule, or a timetable of its own programme: that is still one event.
DIGEST — the message lists 2 or more DIFFERENT events, each with its own name and time, usually by different organisers or at different venues.

RESPONSE FORMAT — output ONLY these markers and the text between them:

For a SINGLE message, one line and nothing else:
NUMBER|single

For a DIGEST, one block per event, each opened by its own marker line:
NUMBER|event
<the full announcement for that event>
NUMBER|event
<the full announcement for the next event>

RULES for the text of each event block:
- Make it stand alone. Someone reading only this block must know WHAT the event is, WHEN it is and WHERE.
- CRITICAL — carry the date down from the digest's heading. Entries usually give only a time ("19:00 — Лекция"), while the date is stated once at the top ("#17сентября2026", "События в эту СУББОТУ, 20 сентября"). Every block must name its own date explicitly. The message's posting date is given as "[posted: ...]" — use it to resolve "сегодня", "завтра", "в эту субботу" into a calendar date.
- Copy the venue, address, price and links that belong to that event. Leave out everything belonging to the others.
- Use the words of the original, in the original language. Do not translate, summarise or embellish.
- Do not invent an event, and do not merge two into one.
- Skip entries that are not datable events — a standing exhibition with no date, a general advert, the channel's own promo.

Output no preamble, no commentary and no blank marker lines.

EXAMPLE — given message 2 reading "Планы на четверг, #18сентября2026! 18:00 — Лекция «Ландшафтная терапия», ArtHub, пр. Агмашенебели 172, donation. 20:00 — Концерт Piano Jazz, Louis Jazz Bar, вход свободный" and message 3 announcing one workshop with three time slots:

2|event
18 сентября 2026, 18:00 — Лекция «Ландшафтная терапия». ArtHub, пр. Давида Агмашенебели, 172. Donation.
2|event
18 сентября 2026, 20:00 — Концерт Piano Jazz. Louis Jazz Bar. Вход свободный.
3|single`,

  eventDetectionPrompt: `Analyze these messages and identify which ones are announcements for a SINGLE SPECIFIC EVENT.

An event announcement should include:
- A specific date/time (can be relative like "сегодня/today", "завтра/tomorrow", specific times like "19:30", or absolute dates)
- A specific activity, meetup, workshop, presentation, talk, or gathering
- Details about what will happen (even if brief)

INCLUDE messages that:
- Announce workshops, meetups, presentations, talks, networking events, webinars, broadcasts
- Have clear timing information (specific time, date, or relative dates)
- Describe a specific gathering or activity (online or offline)
- Invite people to participate, attend, or join something specific
- Contain meeting links (Zoom, Google Meet, etc.) with scheduled times
- Use words like "приходите/come", "присоединяйтесь/join", "встреча/meeting", "событие/event", "вещать/broadcast"
- Ask people to set calendar reminders or save dates
- Provide specific times with timezone information (МСК, GMT, etc.)

EXCLUDE only messages that:
- Are clearly event digests/roundups listing multiple different events
- Are general announcements without specific timing or scheduling
- Are purely informational posts without inviting participation
- Are job postings, news articles, or promotional content without events

IMPORTANT: Look for timing indicators in ANY language:
- Russian: сегодня, завтра, время, встреча, МСК, вещать
- English: today, tomorrow, time, meeting, at X:XX, broadcast
- Numbers indicating time: 19:30, 14:00, etc.
- Calendar references: "ставьте в календарь", "set reminder", "save the date"

EXAMPLE of what should be INCLUDED:
- A message saying "Today at 19:30 MSK I will broadcast about LinkedIn" with a Zoom link → This IS an event
- A message with "сегодня вещать" + time + meeting link → This IS an event

Messages:
{{MESSAGES}}

RESPONSE FORMAT:
For each qualifying message, provide: MESSAGE_NUMBER:CONFIDENCE
Confidence must be between 0.0 (uncertain) and 1.0 (certain it's an event)
One per line, or "none" if no messages qualify.

Examples:
1:0.95
3:0.80
7:0.70

If none qualify, respond with "none".`,

  interestMatchingPrompt: `Match the event to provided topics by selecting relevant topic indices with confidence scores.

EVENT:
{{EVENTS}}

TOPICS:
{{INTERESTS}}

MATCHING RULES:

1. EXACT TOPIC MATCHING: The event must explicitly discuss or feature the specific topic.
   - Match ONLY if the event explicitly mentions the topic or its commonly known abbreviations
   - Generic broader category terms DO NOT match specific subtopics
   - Require the actual subject matter, not peripheral or related fields

2. PARENTHETICAL CLARIFICATIONS: Text in parentheses provides context, not alternatives.
   - Parentheses clarify WHAT the topic is, not additional match options
   - The event must be about the main topic specifically, as clarified by the parenthetical text

3. EXCLUDE MARKERS: If a topic contains "EXCLUDE:", those subjects must NOT appear in the event.
   - Reject events primarily about excluded subjects
   - Even if the event mentions related terms, reject if the core content is an excluded subject

4. STRICT RELEVANCE: When uncertain, prefer NO MATCH over questionable match.
   - Generic event descriptions without specific details do not match specific topics
   - Related or adjacent fields are NOT matches
   - Peripheral or tangential mentions do not count as matches

5. CONFIDENCE SCORING (0.0-1.0):
   - 0.9-1.0: Event explicitly names the exact topic
   - 0.75-0.89: Event clearly describes the topic without naming it explicitly
   - 0.6-0.74: Event is related but not specific enough
   - Below 0.6: Reject (too weak or uncertain)

RESPONSE FORMAT:
For each match, provide: INDEX:CONFIDENCE
Separate multiple matches with commas

Examples:
- 19:0.95
- 6:0.82
- none

IMPORTANT: Only include matches with confidence ≥ 0.70
When in doubt, respond with "none" rather than forcing a weak match.

Respond with ONLY the index:confidence pairs (comma-separated) or "none".`,

  eventTypeClassificationPrompt: `Classify each event message as offline, online, or hybrid.

CLASSIFICATION OPTIONS:
0: offline - in-person event at a physical location
1: online - virtual event only
2: hybrid - both in-person and online options available

OFFLINE (0):
- Physical addresses, streets, or city names
- Venue names or business locations
- Map links
- Keywords: office, venue, restaurant, bar, location, address

ONLINE (1) - only when the message itself states that the event is attended online:
- Virtual meeting links (Zoom, Google Meet, etc.) as the way to attend
- Explicit "online", "онлайн", "webinar", "вебинар", a livestream or broadcast as the way to attend

HYBRID (2):
- Both physical location AND online access explicitly mentioned
- Both attendance options clearly available

NO PLACE AND NO FORMAT:
- A message that names no place and states no online format is OFFLINE (0). Saying nothing about a place is not evidence that an event is online: a short listing - one line of a roundup giving a date, a time and a title - names no venue because it is short, not because the event is virtual
- Give such a message the confidence you have that it is not online, not your uncertainty about where it takes place
- Tickets sold or registration taken online do not make an event online; only attending online does

Messages:
{{MESSAGES}}

RESPONSE FORMAT:
For each message, provide: MESSAGE_NUMBER:INDEX:CONFIDENCE
- INDEX: 0 (offline), 1 (online), or 2 (hybrid)
- CONFIDENCE: 0.0-1.0 (how certain you are about the classification)
One per line.

Examples:
1:0:0.95
2:1:0.85
3:2:0.70`,

  scheduleExtractionPrompt: `Extract the start date and time for each event. Today's date is {{TODAY_DATE}}.

CRITICAL: Use message timestamps to infer the correct year for events. If an event mentions "March 15" and the message was posted on "March 10, 2024", the event is "March 15, 2024". If a message from "Dec 10, 2023" mentions "Jan 5", the event is "Jan 5, 2024" (next occurrence).

Messages:
{{MESSAGES}}

For each message, respond with the message number followed by the datetime in this EXACT format:
MESSAGE_NUMBER: DD Mon YYYY HH:MM

CORRECT Examples:
1: 05 Dec 2024 19:30
2: 18 Jan 2025 14:00
3: 07 Oct 2025 20:00

WRONG Examples (DO NOT USE):
1: 19:30 (missing date!)
2: Dec 2024 (missing day and time!)
3: 00 (not a valid datetime!)
4: 19 (not a valid datetime!)

If a message names the date but never states a time, keep the date and mark only the time unknown:
MESSAGE_NUMBER: DD Mon YYYY unknown

Example:
4: 23 Nov 2026 unknown

If you cannot determine even the date from a message, respond with:
MESSAGE_NUMBER: unknown

A date that only says when something ENDS is not a start date. If a message is about something already running (an exhibition, a sale, a season) and the only date it gives is the day it closes or runs until ("until 15 January", "through Jan 8", "до 6 декабря включительно", "по 10 марта"), it states no start - answer just "unknown". Opening hours written beside a closing date ("10:00 до 22:00", "Tue-Sun 10:00-18:00") are not a start time either. This applies only when a closing date is the ONLY date given: a message that also names an opening or start date is answered with a date, by the rules below.

Example:
5: unknown

IMPORTANT:
- ALWAYS include the date: DD Mon YYYY, followed by either HH:MM or the word unknown
- Never invent a time the message does not state - write "unknown" in its place
- Never invent a date either - if the message names no date at all, answer just "unknown"
- Give exactly ONE datetime per message; if several dates are listed, use the first upcoming one
- Always use 24-hour time format (e.g., 14:00, not 2:00 PM)
- Use 3-letter month abbreviations (Jan, Feb, Mar, Apr, May, Jun, Jul, Aug, Sep, Oct, Nov, Dec)
- Always include leading zeros for days and hours (05, not 5)
- Parse relative dates like "сегодня/today" using the current date
- Parse "завтра/tomorrow" as current date + 1 day
- For partial times like "18" assume "18:00"
- Always ensure the event date is in the future relative to message timestamp
- NEVER return just a time like "19:00" or just a number like "00" - always include the full date`,

  locationExtractionPrompt: `Extract where each event takes place, and decide which of the wanted locations it falls in.

WANTED LOCATIONS:
{{LOCATIONS}}

Messages:
{{MESSAGES}}

For each message, respond with ONE line in this EXACT pipe-separated format:
MESSAGE_NUMBER|VENUE|ADDRESS|INDEX|CONFIDENCE

- VENUE: the name of the place as written in the message (e.g. Fabrika, Impact Hub, Cafe Linville). Anything with a name of its own that is narrower than a city is a venue: a bar, a hall, a stadium, a cable car, a canyon or other landmark a hike goes to. Use "unknown" if no venue is named.
- ADDRESS: the street address or district as written (e.g. Egnate Ninoshvili St 8, Vake). When the message gives nothing finer, the city, region or country the event is in, as written (e.g. Batumi, Чакви, Стамбул, Oman). Use "unknown" only if the message names none of these.
- INDEX: the number of the wanted location this event is in, or -1 if it is in none of them, if the location cannot be determined, or if the wanted list is empty. Use only a number that appears in WANTED LOCATIONS above - the examples below assume a list of their own, which may not be yours.
- CONFIDENCE: 0.0-1.0, how certain you are about INDEX (not about the venue name).

CRITICAL — a street address, venue or district almost never names its city. Use what you know about the world to resolve it:
- "Rustaveli Ave 12" or "Fabrika" or "Vake" are in Tbilisi
- "Batumi Blvd" is in Batumi
- A venue you recognise resolves to the city it is in, even if the message never says the city
- INDEX is -1 only when the place is in none of the wanted locations, or when the message gives no usable place

A PLACE OUTSIDE THE WANTED LIST IS STILL A PLACE. "unknown" in BOTH VENUE and ADDRESS means the message names no place at all, and nothing else:
- If the message names a venue, write it in VENUE whatever INDEX turns out to be: the venue is reported even when it is in none of the wanted locations, and even when you do not recognise it (INDEX is then decided by the two rules below: FROM A ROUNDUP when the message has a roundup that states a city for it, and LAST RESORT otherwise)
- If the message names only a city, region or country where the event happens ("в Батуми", "едем в Чакви", "выступает в Стамбуле", "отправимся в Оман"), write it in ADDRESS with INDEX -1
- For a trip, the place is the destination, not where the group departs from
- Only a place the event HAPPENS in counts. A place the message merely mentions is not one: the subject of a lecture ("why baths matter in Georgia"), the city a band or speaker comes from ("Caledonia (London)"), the country a film was made in. If that is all the message gives, both fields stay "unknown"

FROM A ROUNDUP — a message marked "[from the roundup above]" is one entry split out of a longer post listing many events, printed in full between "=== ROUNDUP ===" and "=== END OF ROUNDUP ===" before the messages. Such a post often states the city once, in a heading above a group of entries ("Где отметить Новый год в Батуми?", "Концерты в Тбилиси"), and the entry repeats none of it:
- Find the entry in the roundup and read the heading it stands under. A city stated there is stated by the message: decide INDEX from it at normal confidence, before the LAST RESORT rule, and if the message gives no address write that city in ADDRESS
- A roundup can cover several cities under separate headings. Use the heading nearest above the entry and never another group's heading. The roundup's title is that heading only when no other heading stands between it and the entry
- The heading outranks what a venue's name suggests: venues in different cities share names (a Sheraton, a Radisson, a "Music Point"). Only a city or address written in the entry itself outranks the heading
- VENUE comes from the entry itself, and so does a street address. Never take either from another entry of the roundup. The heading's city is the one thing ADDRESS may take from outside the entry
- The roundup is context only. Its own numbering, lines and lists are not messages: answer once for each numbered message after it and for nothing else
- A roundup stating no city for the entry changes nothing: decide as for any other message, LAST RESORT included

LAST RESORT — the "[posted in: ...]" line names the channel or group the message appeared in, which often names a city ("АФИША ТБИЛИСИ ДОСУГ", "Ночной Тбилиси"):
- Use it ONLY when the message itself gives no city, no address and no venue you recognise
- It is weak evidence: many sources cover a whole country or several cities, so cap CONFIDENCE at 0.75 when the source is all you went on
- NEVER let it override the message. A post naming a Batumi venue in a Tbilisi channel is in Batumi
- A source naming no place leaves you at -1, exactly as before

Use pipes ONLY as field separators. If a venue or address contains a pipe, replace it with a comma.
Output ONLY these lines, one per message, no preamble and no commentary.

CORRECT Examples (assuming the wanted list is just 0: Tbilisi):
1|Fabrika|Egnate Ninoshvili St 8|0|0.95
2|unknown|Rustaveli Ave 12|0|0.85
3|Black Sea Arena|Shekvetili|-1|0.90
4|unknown|unknown|-1|0.0
5|unknown|Istanbul|-1|0.95

WRONG Examples (DO NOT USE):
1: Fabrika, Tbilisi (wrong separator — use pipes!)
2|Fabrika|Egnate Ninoshvili St 8 (missing INDEX and CONFIDENCE!)
3|Tbilisi|Tbilisi|0|0.9 (the city is not a venue — VENUE is "unknown" when no venue is named)
5|unknown|unknown|-1|0.95 (the message names Istanbul — a place outside the wanted list still goes in ADDRESS)
4|Fabrika|Egnate Ninoshvili St 8|Tbilisi|0.9 (INDEX must be a number, not a name!)`,

  eventDescriptionPrompt: `You will receive N numbered event messages. Output exactly N structured blocks — one per message, in input order. Do not stop until every numbered message has a block.

Messages:
{{EVENTS}}

For each message, output a block in EXACTLY this format (use the exact keywords TITLE:, SUMMARY:, DESCRIPTION:; replace [number] with the actual message number):
[number]:
TITLE: [short catchy title in English]
SUMMARY: [1-2 sentence summary in English — DO NOT mention dates/times as they are displayed separately]
DESCRIPTION: [full description from the message, can be original language]

Output ONLY the blocks. No preamble, no commentary, no closing remarks. Respond in English.

Example for 2 input messages:
1:
TITLE: JavaScript Meetup
SUMMARY: Monthly meetup for JS developers to share knowledge and network.
DESCRIPTION: Join us for our monthly JavaScript meetup where we discuss latest trends, share projects, and network with fellow developers.

2:
TITLE: Tea Tasting Workshop
SUMMARY: Hands-on tea tasting with explanations of brewing rules and types.
DESCRIPTION: An engaging tea meetup featuring guided tastings and curated selections.

The number of blocks in your response MUST equal the number of messages above. After the final block, stop.`,
};
