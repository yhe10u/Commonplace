//! A demo vault: about eighteen months of steady use by one invented person,
//! Sam, a computer science student who goes from a summer break through two
//! semesters, an internship and a final-year thesis to a first job offer.
//!
//! Everything is generated from a fixed seed, so the same day gives the same
//! vault. Dates are counted back from `today`, so the demo always looks current.
//! A handful of ideas (saying yes to everything, sleep and mood, running to
//! think, small steps compounding…) come back in different words over the
//! months, so "Thought this before" and meaning search have real echoes.

use crate::habits::{self, Habit, Schedule};
use crate::journal::{self, Entry};
use crate::{calendar, modules, seed, vault::Vault};
use anyhow::Result;
use chrono::{Datelike, Duration, NaiveDate};
use serde_json::json;
use std::collections::BTreeMap;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % 1_000_000) as f64 / 1_000_000.0
    }
    fn pick<'a, T>(&mut self, xs: &'a [T]) -> &'a T {
        &xs[(self.next() * xs.len() as f64) as usize % xs.len()]
    }
    fn chance(&mut self, p: f64) -> bool {
        self.next() < p
    }
}

/// How many days before `today` the demo begins.
pub const SPAN: i64 = 540;

fn ymd(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

// ---------- the story, in phases (days before today) ----------

struct Phase {
    from: i64,
    to: i64,
    tags: &'static [&'static str],
    mood: f64,
    /// chance of writing on a given day
    write: f64,
    days: &'static [&'static str],
    titles: &'static [&'static str],
}

const PHASES: &[Phase] = &[
    Phase {
        from: 540, to: 470, tags: &["summer"], mood: 3.6, write: 0.78,
        days: &[
            "Slept in, then spent the afternoon at the café near the plaza with a book. No plans is its own kind of plan.",
            "Helped Mom reorganise the kitchen cabinets. Found my old Grade 6 notebooks and laughed at my handwriting.",
            "Tried a Rust tutorial for an hour. The borrow checker and I are not friends yet.",
            "Went swimming with my cousins. My shoulders are sunburnt but it was worth it.",
            "Rainy all day. Watched two episodes of something forgettable and cleaned my desk.",
            "Walked to the market early with Lola. She knows every vendor by name.",
            "Fixed the leaking faucet with a YouTube video and too much tape. It holds.",
            "Spent the evening sketching app ideas on paper. Most are bad; one might not be.",
        ],
        titles: &["Slow summer day", "Nothing much, and that's fine", "Rain and a clean desk", "A lazy good day", "Market morning", "Small fixes"],
    },
    Phase {
        from: 470, to: 362, tags: &["uni"], mood: 3.3, write: 0.84,
        days: &[
            "Networks lecture ran long. I followed about two thirds of it and wrote down questions for the rest.",
            "Org meeting until 9pm. Somehow I'm now in charge of the logistics for the fundraiser too.",
            "Group project: we finally split the work properly. I took the backend because of course I did.",
            "Library until closing. Got through the operating systems readings and one past exam.",
            "Lab exercise took three hours because I misread one instruction. Lesson learned, again.",
            "Jeepney was packed so I walked the last kilometre. Weirdly the best part of the day.",
            "Quiz in algorithms went okay. Dynamic programming is starting to feel less like magic.",
            "Ate lunch alone and read instead of scrolling. Felt calmer the whole afternoon.",
            "Spent the night debugging the group project's login. It was a typo in an environment variable.",
        ],
        titles: &["Long lecture day", "Library until closing", "Group project night", "Too many meetings", "Quiz day", "Busy but okay", "Back to the grind"],
    },
    Phase {
        from: 362, to: 338, tags: &["family", "holidays"], mood: 4.1, write: 0.75,
        days: &[
            "Christmas prep with the whole family. My job was wrapping, which I'm famously bad at.",
            "Noche Buena at Tita's place. Too much food, too many questions about my love life.",
            "Played board games until 2am with the cousins. I lost every round and didn't care.",
            "Quiet day at home after the noise of the holidays. Read most of a novel.",
            "Drove up to Tagaytay with the family. Cold air, bulalo, and Dad telling the same stories.",
            "Wrote down what I want this year to look like. Fewer commitments, more depth.",
        ],
        titles: &["Holiday noise", "Family day", "Quiet after the holidays", "Looking back on the year", "Trip up the mountain"],
    },
    Phase {
        from: 338, to: 212, tags: &["uni", "thesis"], mood: 3.4, write: 0.85,
        days: &[
            "Thesis group met with our adviser. She liked the topic but wants a sharper research question.",
            "Spent the morning on literature review. Three papers in, I finally see what the field argues about.",
            "Sent out four internship applications. Refreshed my inbox too many times afterwards.",
            "Software engineering class: we did code reviews of each other's work. Humbling and useful.",
            "Rewrote the thesis proposal intro for the third time. It's getting shorter, which feels right.",
            "Had an internship interview over Zoom. Blanked on one question, recovered on the next.",
            "Org elections. I said no to running for VP and felt lighter immediately.",
            "Stayed up too late preparing slides. The defence of the proposal is next week.",
            "Coffee with Mia after class. She's applying abroad and it made me think about what I want.",
        ],
        titles: &["Thesis meeting", "Lit review day", "Applications out", "Interview nerves", "Proposal rewrite", "Second semester grind", "A good class"],
    },
    Phase {
        from: 212, to: 122, tags: &["work", "internship"], mood: 3.7, write: 0.8,
        days: &[
            "Internship: paired with Carlo on a bug in the payments service. Learned more in two hours than in a week of tutorials.",
            "Standup, then a long afternoon of reading code I didn't write. Started a glossary of the codebase.",
            "Shipped my first change to production. It was one line. I'm still proud.",
            "Commute took 90 minutes each way. Listened to a whole audiobook chapter and called it reading.",
            "My PR got twenty comments. Most were small, a few were things I'd never have thought of.",
            "Team lunch. Everyone is kinder than I expected and busier than I imagined.",
            "Worked from home. Got more done but missed the noise of the office.",
            "Demo day for interns. My part worked on the first try, which never happens in rehearsal.",
        ],
        titles: &["Internship day", "First change shipped", "Code review lessons", "Long commute", "Work from home", "Demo day"],
    },
    Phase {
        from: 122, to: 0, tags: &["uni", "thesis"], mood: 3.6, write: 0.88,
        days: &[
            "Thesis: the model finally runs end to end. The results are meh but they exist.",
            "Worked on my side project, a local-first app for notes and habits. Built the habit log today.",
            "Adviser meeting went well. Chapter 2 needs restructuring but the core argument holds.",
            "Final-year classes are lighter but the thesis fills every gap they leave.",
            "Applied to three junior developer roles. Wrote each cover letter from scratch this time.",
            "Second interview with the fintech team. They asked about my internship project in detail.",
            "Spent Saturday morning refactoring the side project. Deleted more code than I wrote.",
            "Defence rehearsal with the group. We cut ten slides and it got better.",
            "Walked around campus at dusk and realised this is my last semester here.",
        ],
        titles: &["Thesis progress", "Side project night", "Adviser meeting", "Applications again", "Refactor Saturday", "Last semester feelings", "Rehearsal"],
    },
];

/// Ideas that come back over the months, each in several wordings, so the
/// idea engine has something to find.
struct Theme {
    tag: &'static str,
    mood: f64,
    titles: &'static [&'static str],
    lines: &'static [&'static str],
}

const THEMES: &[Theme] = &[
    Theme {
        tag: "boundaries", mood: -0.6,
        titles: &["Said yes too many times", "Overcommitted again", "Learning to say no"],
        lines: &[
            "I keep saying yes to everyone and then have no time left for my own work. Every yes is a quiet no to something I care about.",
            "Agreed to help with another event even though I'm already drowning. Why is it so hard to disappoint people for five seconds?",
            "Noticed the pattern again: someone asks, I say yes before I've even thought. Next time I'll say 'let me check' first.",
            "Said no to a request today and the world did not end. I had the whole evening for the thesis instead.",
            "My calendar is full of other people's priorities. If I don't protect time for my own goals, nobody will.",
        ],
    },
    Theme {
        tag: "sleep", mood: -0.4,
        titles: &["Tired and foggy", "Sleep matters more than I admit", "Late night, bad morning"],
        lines: &[
            "Slept at 2am again and the whole day felt grey. My mood is basically a sleep tracker.",
            "Went to bed before midnight three nights in a row and I'm noticeably kinder to everyone, myself included.",
            "Stayed up scrolling for no reason. Tomorrow-me pays for tonight-me's choices, every single time.",
            "Bad sleep makes everything look harder than it is. Worth remembering before I judge my own work at 1am.",
        ],
    },
    Theme {
        tag: "running", mood: 0.6,
        titles: &["Running clears my head", "Good run", "Thinking on the move"],
        lines: &[
            "Went for a run when I was stuck on a problem and solved it somewhere around the second kilometre.",
            "Running is the only time my brain stops narrating. I come back with fewer thoughts and better ones.",
            "Didn't want to run, ran anyway, felt better within ten minutes. This happens every time and I still forget.",
            "Ran by the bay at sunrise. My legs were slow but my head was clear for the rest of the day.",
        ],
    },
    Theme {
        tag: "comparison", mood: -0.5,
        titles: &["Comparing myself again", "Everyone else seems ahead", "My own pace"],
        lines: &[
            "Saw a classmate's internship announcement and spiralled for an hour. Their timeline is not my timeline.",
            "Scrolling LinkedIn makes me feel behind on a race I never signed up for.",
            "Comparing my behind-the-scenes to everyone's highlight reel again. Closed the app and went for a walk.",
            "Mia said she feels behind too. Maybe everyone does, and the people who look ahead are just better at hiding it.",
        ],
    },
    Theme {
        tag: "progress", mood: 0.4,
        titles: &["Small steps add up", "Tiny progress", "Consistency beats intensity"],
        lines: &[
            "Twenty minutes a day doesn't feel like much, but I've read more this month than in all of last year.",
            "Looked back at my notes from months ago and realised how much I've learned without noticing.",
            "Progress is boring up close. It only looks like something when you zoom out.",
            "Did one small thing on the thesis even though I didn't feel like it. Small and done beats big and imagined.",
        ],
    },
    Theme {
        tag: "starting", mood: -0.2,
        titles: &["Afraid to start", "The hardest part is starting", "Just begin"],
        lines: &[
            "I procrastinated all morning because the task felt too big. Once I started it took forty minutes.",
            "Fear of doing it badly keeps me from doing it at all. A bad first draft is still a draft.",
            "Told myself I'd work for just five minutes. Two hours later I looked up.",
        ],
    },
    Theme {
        tag: "rest", mood: 0.5,
        titles: &["Rest is not laziness", "A real day off", "Permission to stop"],
        lines: &[
            "Took a full day off without guilt for the first time in weeks. Came back with ideas I couldn't find while grinding.",
            "Resting isn't the opposite of working; it's part of it. My best thinking happens when I stop forcing it.",
            "Spent the afternoon doing nothing productive and felt my shoulders drop for the first time in days.",
        ],
    },
    Theme {
        tag: "people", mood: 0.7,
        titles: &["Grateful for people", "Good conversation", "Calling home"],
        lines: &[
            "Called home and talked to Mom for an hour. I always feel more like myself after.",
            "Dinner with old friends. We talked about how strange it is that our twenties feel long and short at once.",
            "Carlo stayed late to help me understand the payments code. People are more generous than I expect.",
            "Lola sent a voice message just to say she's proud of me. Played it three times.",
        ],
    },
    Theme {
        tag: "learning", mood: 0.3,
        titles: &["Learning by building", "Something clicked", "Understanding, finally"],
        lines: &[
            "I understood recursion properly only after building something that needed it. Tutorials never got me there.",
            "Explaining the concept to Mia was the moment I actually understood it myself.",
            "Writing notes in my own words is slower but the ideas actually stay this time.",
            "Built a tiny version of the thing instead of reading another article about it. Learned twice as much.",
        ],
    },
];

const GRATEFUL: &[&str] = &[
    "Good coffee", "A quiet morning", "Mom's sinigang", "Rain on the roof", "Mia's encouragement", "A long walk",
    "A finished task", "Cold water after a run", "A good book", "Laughing with the cousins", "Carlo's patience",
    "The library being open late", "Lola's voice message", "An early night", "Sunlight in my room", "A clean desk",
];
const TOMORROW: &[&str] = &[
    "Read 20 pages", "Reply to the adviser", "Laundry", "Call home", "Finish the lab write-up", "Plan the week",
    "Run before class", "Review notes for the quiz", "Fix the failing test", "Buy groceries", "Back up the laptop",
    "Draft the next section", "Clean up the inbox", "Stretch",
];

/// Days written on purpose, with their own words: the turning points.
fn milestones() -> Vec<(i64, &'static str, &'static [&'static str], i64, i64, &'static str)> {
    vec![
        (533, "First run in years", &["running", "health"], 4, 3, "Ran 2 km and had to stop twice. My lungs hate me. Starting a [[Run]] habit anyway, three times a week.\n\nThe point is to keep showing up, not to be fast."),
        (498, "Starting a reading habit", &["reading"], 4, 4, "Decided on [[Read 20 min]] a day instead of big reading goals I never keep. Started with *Atomic Habits*, which feels on the nose."),
        (471, "First day of third year", &["uni"], 3, 4, "New semester, new schedule. Signed up for the org again and already have three meetings this week. Hmm.\n\nGoal: actually keep the habits going when things get busy."),
        (418, "Burnt out", &["uni", "boundaries", "sleep"], 1, 1, "I've been sleeping four hours a night for two weeks. I cried in the CR after the org meeting. I said yes to everything this semester and now I can't do any of it well.\n\nTalked to Mia. She said: you're allowed to drop things. I'm dropping the fundraiser logistics."),
        (414, "Recovering", &["rest", "boundaries"], 3, 2, "Stepped down from the fundraiser team. Slept nine hours. Still behind but it feels possible again.\n\nWrote a note to future me: [[Saying no is a skill]]."),
        (368, "Last exam done", &["uni"], 5, 3, "Finished the operating systems exam. Not sure how it went but it's over. Celebrated with milk tea and a nap."),
        (356, "Noche Buena", &["family", "holidays"], 5, 4, "The whole family at Tita's house. Lola told the story of how she met Lolo again and I recorded it this time."),
        (349, "Intentions for the year", &["reflection"], 4, 4, "Not resolutions. Intentions:\n\n- Fewer commitments, deeper work\n- Protect sleep\n- Keep running, maybe a 10K\n- Write notes in my own words ([[Atomic notes]])\n- Get an internship\n\nAdding [[Meditate]] and [[Gym]] as new habits. Let's see which ones survive February."),
        (296, "Proposal approved", &["thesis", "uni"], 5, 4, "Our thesis proposal passed with minor revisions! The adviser said the research question is 'finally sharp'. I'll take it."),
        (268, "Internship offer", &["work"], 5, 5, "Got the internship at the fintech startup! Starting in June. I read the email four times to make sure."),
        (255, "Quit Japanese, for now", &["reflection", "boundaries"], 3, 3, "Archived the Japanese practice habit. I kept it out of guilt, not interest. Dropping it makes room for the things I actually want.\n\nThat's the same lesson as last October, in a smaller size."),
        (210, "First day at the internship", &["work", "internship"], 4, 4, "Got my laptop, met the team, broke nothing. Carlo is my buddy. The codebase is huge and I understand maybe 3% of it."),
        (171, "Shipped my first feature", &["work", "progress"], 5, 4, "A small feature, but it's mine and it's live. My PR had twenty comments and I learned from every one."),
        (128, "Last day of the internship", &["work"], 4, 3, "Goodbye lunch with the team. They said I'd be welcome back. Carlo gave me a book: *A Philosophy of Software Design*."),
        (96, "10K!", &["running", "progress"], 5, 4, "Finished my first 10K in 58:41. A year and a half ago I couldn't run 2 km without stopping.\n\nThis is the clearest proof I have that [[Habits compound]]."),
        (63, "Started the side project", &["ideas", "learning"], 4, 4, "Started building a local-first app that ties my journal, habits and notes together. Everything in plain Markdown files.\n\nIt's the thing I've wanted since that summer of sketching on paper."),
        (35, "Job offer", &["work", "career"], 5, 5, "The fintech team made me an offer for a junior developer role, starting after graduation. I said yes, and this is one yes I'm sure about."),
        (9, "Defence date set", &["thesis"], 4, 3, "Thesis defence is in January. Chapter 2 is done, chapter 3 is mostly results. Nervous, but in the good, prepared way."),
    ]
}

fn weekly_review(rng: &mut Rng, d: NaiveDate, phase: &Phase) -> String {
    let wins = [
        "Kept my habits going most days", "Finished the reading for the week", "Said no to one thing I didn't want",
        "Ran three times", "Made real progress on the thesis", "Got good feedback on my work", "Slept before midnight most nights",
    ];
    let struggles = [
        "Too much scrolling at night", "Procrastinated on the hard task", "Skipped a run", "Felt behind again",
        "Too many meetings", "Stayed up late twice", "Didn't call home",
    ];
    let focus = ["Protect mornings for deep work", "Sleep before midnight", "Run three times", "One thesis section", "Call home on Sunday", "Read every day"];
    let w1 = rng.pick(&wins);
    let w2 = rng.pick(&wins);
    let s1 = rng.pick(&struggles);
    let line = rng.pick(phase.days);
    format!(
        "## Week {} in one sentence\n{line}\n\n## Wins\n- {w1}\n{}\n## Struggles\n- {s1}\n\n## Habits check\n[[Read 20 min]] and [[Run]] held up; [[Sleep before midnight]] is still the weak one.\n\n## Next week's focus\n- [ ] {}\n",
        d.iso_week().week(),
        if w1 != w2 { format!("- {w2}\n") } else { String::new() },
        rng.pick(&focus),
    )
}

// ---------- habits ----------

struct HabitPlan {
    habit: Habit,
    /// days before today it was created; archived ones stop at `until`
    from: i64,
    until: i64,
    base: f64,
    gain: f64,
}

fn habit(name: &str, icon: &str, color: &str, kind: &str, target: f64, unit: &str, schedule: Schedule, area: &str, why: &str) -> Habit {
    Habit {
        id: String::new(),
        path: String::new(),
        name: name.into(),
        icon: icon.into(),
        color: color.into(),
        kind: kind.into(),
        target,
        unit: unit.into(),
        schedule,
        area: area.into(),
        archived: false,
        created: String::new(),
        order: 0,
        notes: Some(format!("Why I keep this habit:\n\n- {why}\n")),
    }
}

fn daily() -> Schedule {
    Schedule::default()
}

fn habits_and_checkins(v: &Vault, today: NaiveDate, rng: &mut Rng) -> Result<()> {
    let wd = |days: &[u32]| Schedule { kind: "weekdays".into(), days: days.to_vec(), times: 0 };
    let pw = |n: u32| Schedule { kind: "per_week".into(), days: vec![], times: n };
    let plans = vec![
        HabitPlan { habit: habit("Read 20 min", "📖", "#7aa7e8", "duration", 20.0, "min", daily(), "Mind", "Twenty minutes a day adds up to a lot of books."), from: 498, until: 0, base: 0.62, gain: 0.25 },
        HabitPlan { habit: habit("Run", "🏃", "#7cc79a", "check", 1.0, "", wd(&[1, 3, 6]), "Health", "It's the only thing that reliably clears my head."), from: 533, until: 0, base: 0.55, gain: 0.3 },
        HabitPlan { habit: habit("Drink water", "💧", "#5cc8c0", "count", 8.0, "glasses", daily(), "Health", "Fewer headaches."), from: 520, until: 0, base: 0.55, gain: 0.2 },
        HabitPlan { habit: habit("Sleep before midnight", "🌙", "#e87a8f", "check", 1.0, "", daily(), "Health", "My mood is basically a sleep tracker."), from: 470, until: 0, base: 0.4, gain: 0.3 },
        HabitPlan { habit: habit("Meditate", "🧘", "#a98ae8", "duration", 10.0, "min", daily(), "Mind", "Ten minutes of not reacting to anything."), from: 349, until: 0, base: 0.5, gain: 0.3 },
        HabitPlan { habit: habit("Gym", "🏋️", "#e8a25c", "check", 1.0, "", pw(3), "Health", "Strength for running, and for carrying groceries."), from: 349, until: 0, base: 0.45, gain: 0.2 },
        HabitPlan { habit: habit("Japanese practice", "🗾", "#d9b45c", "duration", 15.0, "min", daily(), "Mind", "I wanted to read manga without translations."), from: 460, until: 255, base: 0.5, gain: -0.25 },
        HabitPlan { habit: habit("No phone after 11pm", "📵", "#8a9bb0", "check", 1.0, "", daily(), "Mind", "Scrolling steals my sleep."), from: 150, until: 0, base: 0.5, gain: 0.25 },
    ];
    let t = ymd(today);
    let mut saved = vec![];
    for (i, mut p) in plans.into_iter().enumerate() {
        p.habit.order = i as i64;
        p.habit.created = ymd(today - Duration::days(p.from));
        p.habit.archived = p.until > 0;
        p.habit = habits::save(v, &p.habit, &t)?;
        saved.push(p);
    }
    let mut months: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for ago in (1..=SPAN).rev() {
        let d = today - Duration::days(ago);
        // harder stretches: burnout, exams, the first weeks of the internship
        let slump = matches!(ago, 405..=425) || matches!(ago, 360..=375) || matches!(ago, 200..=212);
        let holiday = matches!(ago, 338..=362);
        for p in &saved {
            if ago > p.from || (p.until > 0 && ago < p.until) {
                continue;
            }
            let h = &p.habit;
            let wday = d.weekday().number_from_monday();
            let due = match h.schedule.kind.as_str() {
                "weekdays" => h.schedule.days.contains(&wday),
                "per_week" => [1, 3, 5].contains(&wday) || rng.chance(0.12),
                _ => true,
            };
            // the gym lapses after February and comes back in July
            if h.name == "Gym" && matches!(ago, 160..=300) && !rng.chance(0.15) {
                continue;
            }
            let age = (p.from - ago) as f64 / p.from.max(1) as f64;
            let mut prob = p.base + p.gain * age;
            if slump {
                prob -= 0.3;
            }
            if holiday {
                prob -= 0.15;
            }
            if !due || !rng.chance(prob.clamp(0.05, 0.97)) {
                continue;
            }
            let (value, note) = match h.kind.as_str() {
                "count" => ((h.target - 3.0 + (rng.next() * 4.0).floor()).max(1.0), String::new()),
                "duration" => ((h.target * (0.8 + rng.next() * 1.2)).round().max(1.0), String::new()),
                _ if h.name == "Run" => {
                    // distance grows from 2 km to about 10 km over the months
                    let km = 2.0 + 7.5 * ((p.from - ago) as f64 / p.from as f64) + rng.next() * 1.5;
                    (1.0, format!("{km:.1} km"))
                }
                _ => (1.0, String::new()),
            };
            months
                .entry(format!("{:04}-{:02}", d.year(), d.month()))
                .or_default()
                .push(format!("{},{},{},{}", ymd(d), h.id, value, note));
        }
    }
    for (month, rows) in months {
        v.write(&format!("Habits/_log/{month}.csv"), &format!("date,habit,value,note\n{}\n", rows.join("\n")))?;
    }
    Ok(())
}

// ---------- journal ----------

fn journal_entries(v: &Vault, today: NaiveDate, rng: &mut Rng) -> Result<()> {
    let marks: BTreeMap<i64, _> = milestones().into_iter().map(|m| (m.0, m)).collect();
    // a few stretches without writing, as happens
    let gaps = [(421, 419), (360, 359), (330, 327), (240, 238), (150, 147), (60, 58)];
    let mut theme_turn = 0usize;
    for ago in (1..=SPAN).rev() {
        let d = today - Duration::days(ago);
        let date = ymd(d);
        if let Some((_, title, tags, mood, energy, text)) = marks.get(&ago) {
            journal::save(v, &Entry {
                date,
                title: title.to_string(),
                mood: Some(*mood),
                energy: Some(*energy),
                tags: tags.iter().map(|s| s.to_string()).collect(),
                body: format!("## What happened\n{text}\n\n## Grateful for\n- {}\n", rng.pick(GRATEFUL)),
                ..Default::default()
            })?;
            continue;
        }
        let phase = PHASES.iter().find(|p| ago <= p.from && ago > p.to).unwrap_or(&PHASES[PHASES.len() - 1]);
        // the last four weeks are unbroken, so the current streak shows steady use
        if gaps.iter().any(|(a, b)| ago <= *a && ago >= *b) || (ago > 28 && !rng.chance(phase.write)) {
            continue;
        }
        let mut tags: Vec<String> = phase.tags.iter().map(|s| s.to_string()).collect();
        let mut mood = phase.mood + (rng.next() - 0.5) * 1.6;
        let mut energy = 3.0 + (rng.next() - 0.5) * 2.4;
        let (title, body);
        if d.weekday().number_from_monday() == 7 && rng.chance(0.7) {
            title = format!("Week {} review", d.iso_week().week());
            body = weekly_review(rng, d, phase);
            tags.push("weekly-review".into());
        } else {
            let day = rng.pick(phase.days).to_string();
            let mut text = day.clone();
            let mut t = rng.pick(phase.titles).to_string();
            // about two in five entries carry one of the recurring ideas
            if rng.chance(0.42) {
                theme_turn += 1 + (rng.next() * 3.0) as usize;
                let th = &THEMES[theme_turn % THEMES.len()];
                text = format!("{day}\n\n{}", rng.pick(th.lines));
                t = rng.pick(th.titles).to_string();
                tags.push(th.tag.into());
                mood += th.mood;
                if th.tag == "sleep" {
                    energy -= 1.0;
                }
            }
            if rng.chance(0.18) {
                text.push_str(&format!("\n\n{}", rng.pick(&[
                    "Did my [[Read 20 min]] on the bus.",
                    "Went for a [[Run]] after class.",
                    "Skipped [[Meditate]] again. Tomorrow.",
                    "Actually slept before midnight. [[Sleep before midnight]] streak going.",
                    "Wrote a new note: [[Learn by building]].",
                    "Reread [[Habits compound]] and felt better about the slow weeks.",
                ])));
            }
            let mut tasks = vec![rng.pick(TOMORROW).to_string()];
            let second = rng.pick(TOMORROW).to_string();
            if second != tasks[0] {
                tasks.push(second);
            }
            title = t;
            body = format!(
                "## What happened\n{text}\n\n## Grateful for\n- {}\n\n## Tomorrow\n{}\n",
                rng.pick(GRATEFUL),
                tasks.iter().enumerate().map(|(i, x)| format!("- [{}] {x}", if i == 0 && rng.chance(0.6) { "x" } else { " " })).collect::<Vec<_>>().join("\n"),
            );
        }
        // slumps feel like slumps
        if matches!(ago, 405..=425) || matches!(ago, 360..=375) {
            mood -= 0.9;
            energy -= 0.8;
        }
        tags.dedup();
        journal::save(v, &Entry {
            date,
            title,
            mood: Some(mood.round().clamp(1.0, 5.0) as i64),
            energy: Some(energy.round().clamp(1.0, 5.0) as i64),
            tags,
            body,
            ..Default::default()
        })?;
    }
    Ok(())
}

// ---------- notes ----------

struct N {
    title: &'static str,
    folder: &'static str,
    kind: &'static str,
    tags: &'static [&'static str],
    ago: i64,
    seq: &'static str,
    source: &'static str,
    body: &'static str,
}

const NOTES: &[N] = &[
    // maps of content
    N { title: "How I learn", folder: "", kind: "moc", tags: &["learning"], ago: 300, seq: "", source: "",
        body: "My map of notes on learning, studying and remembering.\n\n## Principles\n- [[Learn by building]]\n- [[Explaining is understanding]]\n- [[Spaced repetition]]\n- [[Atomic notes]]\n\n## Habits that support it\n- [[Habits compound]]\n- [[Sleep is a study tool]]\n" },
    N { title: "Living well", folder: "", kind: "moc", tags: &["life"], ago: 260, seq: "", source: "",
        body: "A map of what I've learned about energy, boundaries and rest.\n\n- [[Saying no is a skill]]\n- [[Rest is part of the work]]\n- [[Sleep is a study tool]]\n- [[Running as thinking]]\n- [[Comparison is a bad compass]]\n- [[Start smaller than feels useful]]\n" },
    N { title: "Software craft", folder: "", kind: "moc", tags: &["programming"], ago: 190, seq: "", source: "",
        body: "Notes from the internship and the side project about writing software.\n\n- [[Read the code before changing it]]\n- [[Small pull requests]]\n- [[Deep modules]]\n- [[Local-first software]]\n- [[Plain text lasts]]\n- [[Naming is design]]\n" },
    // learning
    N { title: "Learn by building", folder: "Learning", kind: "permanent", tags: &["learning"], ago: 470, seq: "1", source: "",
        body: "I understand an idea when I've used it to make something, not when I've read about it. Tutorials give the feeling of understanding; building gives the real thing.\n\nThe recursion example: three articles did nothing, one small parser did everything.\n\nRelated: [[Explaining is understanding]].\n" },
    N { title: "Explaining is understanding", folder: "Learning", kind: "permanent", tags: &["learning"], ago: 420, seq: "1a", source: "",
        body: "If I can't explain it simply, I don't understand it yet. Explaining exposes the gaps that rereading hides.\n\nContinues [[Learn by building]]: building and explaining are both ways of producing, not consuming.\n" },
    N { title: "Teaching forces structure", folder: "Learning", kind: "permanent", tags: &["learning"], ago: 380, seq: "1a1", source: "",
        body: "When I explained dynamic programming to Mia I had to put the ideas in an order. The order was the understanding.\n" },
    N { title: "Notes in my own words", folder: "Learning", kind: "permanent", tags: &["learning", "pkm"], ago: 340, seq: "1b", source: "",
        body: "Copying highlights feels productive but nothing sticks. Rewriting an idea in my own words is slower and it's the only version I remember.\n\nSee [[Atomic notes]].\n" },
    N { title: "Spaced repetition", folder: "Learning", kind: "literature", tags: &["learning"], ago: 330, seq: "", source: "Make It Stick (Brown, Roediger, McDaniel)",
        body: "Reviewing at growing intervals beats cramming. Each review should be effortful recall, not rereading.\n\n- Retrieval practice > rereading\n- Interleave topics\n- Difficulty is a feature\n\nRelated: [[Habits compound]], in the same way reviews do.\n" },
    N { title: "Atomic notes", folder: "Learning", kind: "permanent", tags: &["pkm"], ago: 310, seq: "", source: "",
        body: "Each note holds one idea, written in my own words, so it can be linked from many places. Small notes are easy to reuse; big notes are easy to forget.\n\nBuilds on [[Notes in my own words]].\n" },
    N { title: "Sleep is a study tool", folder: "Learning", kind: "permanent", tags: &["sleep", "learning"], ago: 405, seq: "", source: "",
        body: "Memory consolidates during sleep. Staying up to study trades tomorrow's understanding for tonight's coverage.\n\nMy own data: the weeks I kept [[Sleep before midnight]] were the weeks quizzes went well.\n" },
    // life
    N { title: "Saying no is a skill", folder: "Life", kind: "permanent", tags: &["boundaries"], ago: 414, seq: "2", source: "",
        body: "Every yes is a quiet no to something else, usually my own work. Saying no well is a skill: say \"let me check\" first, decline the task not the person, and offer something smaller if I want to help.\n\nWritten the week after burning out in October.\n" },
    N { title: "Protect time for your own goals", folder: "Life", kind: "permanent", tags: &["boundaries"], ago: 300, seq: "2a", source: "",
        body: "If my calendar only holds other people's requests, my own goals get the leftovers. Block the mornings first, then say yes to what fits.\n\nContinues [[Saying no is a skill]].\n" },
    N { title: "Quitting is allowed", folder: "Life", kind: "permanent", tags: &["boundaries"], ago: 255, seq: "2b", source: "",
        body: "Dropping Japanese practice felt like failing, but I'd kept it out of guilt. Quitting the wrong thing is how I make room for the right one.\n" },
    N { title: "Rest is part of the work", folder: "Life", kind: "permanent", tags: &["rest"], ago: 360, seq: "", source: "",
        body: "My best ideas come when I stop forcing them: on runs, in the shower, on the day off. Rest isn't the opposite of work; it's the part where the work settles.\n" },
    N { title: "Running as thinking", folder: "Life", kind: "permanent", tags: &["running"], ago: 450, seq: "", source: "",
        body: "When I'm stuck, a run unsticks me more reliably than another hour at the desk. Something about the rhythm lets the problem sit in the background.\n\nSee [[Rest is part of the work]].\n" },
    N { title: "Comparison is a bad compass", folder: "Life", kind: "permanent", tags: &["comparison"], ago: 280, seq: "", source: "",
        body: "Comparing my behind-the-scenes to someone's highlight reel tells me nothing about where I should go. The only useful comparison is with myself a year ago.\n\n[[Habits compound]] is the better lens.\n" },
    N { title: "Start smaller than feels useful", folder: "Life", kind: "permanent", tags: &["starting"], ago: 240, seq: "", source: "",
        body: "When a task feels too big I procrastinate. Five minutes is small enough to start, and starting is most of the battle.\n" },
    N { title: "Habits compound", folder: "Life", kind: "permanent", tags: &["habits", "progress"], ago: 480, seq: "", source: "",
        body: "Small daily actions add up nonlinearly. One percent better each day is about 37 times better after a year.\n\nProof from my own life: from 2 km with stops to a 10K in about fifteen months of [[Run]] three times a week.\n" },
    N { title: "Atomic Habits", folder: "Books", kind: "literature", tags: &["habits", "books"], ago: 495, seq: "", source: "James Clear, Atomic Habits",
        body: "- Make it obvious, attractive, easy, satisfying\n- Identity first: \"I'm someone who runs\"\n- Never miss twice\n\nWhat I took from it: [[Habits compound]], and design the environment instead of relying on willpower.\n" },
    N { title: "A Philosophy of Software Design", folder: "Books", kind: "literature", tags: &["programming", "books"], ago: 120, seq: "", source: "John Ousterhout",
        body: "Gift from Carlo on my last internship day.\n\n- Complexity is anything that makes a system hard to understand or change\n- [[Deep modules]]: simple interface, lots of functionality behind it\n- Design it twice\n" },
    N { title: "Four Thousand Weeks", folder: "Books", kind: "literature", tags: &["books", "boundaries"], ago: 230, seq: "", source: "Oliver Burkeman",
        body: "We can't do everything, so the question is what to neglect on purpose. Reading this made [[Quitting is allowed]] feel less like failure.\n" },
    // programming
    N { title: "Read the code before changing it", folder: "Programming", kind: "permanent", tags: &["programming"], ago: 205, seq: "3", source: "",
        body: "My first week at the internship I wanted to fix things immediately. Carlo's advice: read until you can predict what the code does, then change it.\n" },
    N { title: "Small pull requests", folder: "Programming", kind: "permanent", tags: &["programming"], ago: 172, seq: "3a", source: "",
        body: "Small PRs get reviewed faster, get better comments, and break less. My twenty-comment PR taught me this the hard way.\n\nContinues [[Read the code before changing it]].\n" },
    N { title: "Naming is design", folder: "Programming", kind: "permanent", tags: &["programming"], ago: 150, seq: "3b", source: "",
        body: "If I can't name a function well, I don't know what it does yet. Renaming is often the first step of a refactor.\n" },
    N { title: "Deep modules", folder: "Programming", kind: "permanent", tags: &["programming"], ago: 110, seq: "", source: "",
        body: "A good module hides a lot behind a small interface. Shallow modules (big interface, little behind it) add complexity without paying for it.\n\nFrom [[A Philosophy of Software Design]].\n" },
    N { title: "Local-first software", folder: "Programming", kind: "permanent", tags: &["programming", "ideas"], ago: 70, seq: "", source: "",
        body: "Software where your data lives on your device first and syncs second. Works offline, stays fast, and you keep your data if the company disappears.\n\nThe idea behind my side project. See [[Plain text lasts]].\n" },
    N { title: "Plain text lasts", folder: "Programming", kind: "permanent", tags: &["programming", "pkm"], ago: 62, seq: "", source: "",
        body: "Markdown files will open in fifty years. Proprietary formats might not open in five.\n" },
    // inbox
    N { title: "Look into: interleaved practice for the defence", folder: "", kind: "fleeting", tags: &["thesis"], ago: 6, seq: "", source: "",
        body: "Could I rehearse the defence by mixing questions from all chapters instead of one chapter at a time?\n" },
    N { title: "App idea: weekly review on Sunday", folder: "", kind: "fleeting", tags: &["ideas"], ago: 4, seq: "", source: "",
        body: "Home widget that asks three questions every Sunday.\n" },
    N { title: "Ask Carlo about onboarding docs", folder: "", kind: "fleeting", tags: &["career"], ago: 2, seq: "", source: "",
        body: "Before I start in February: what should I read first?\n" },
];

fn notes(v: &Vault, today: NaiveDate) -> Result<()> {
    for (i, n) in NOTES.iter().enumerate() {
        let created = today - Duration::days(n.ago);
        let name = crate::markdown::safe_filename(n.title);
        let rel = if n.folder.is_empty() { format!("Notes/{name}.md") } else { format!("Notes/{}/{name}.md", n.folder) };
        let mut fm = format!("---\nid: '{}{:02}0000'\ntype: {}\ncreated: {}\n", created.format("%Y%m%d"), i % 24, n.kind, ymd(created));
        if !n.tags.is_empty() {
            fm.push_str(&format!("tags:\n{}", n.tags.iter().map(|t| format!("- {t}\n")).collect::<String>()));
        }
        if !n.source.is_empty() {
            fm.push_str(&format!("source: {}\n", n.source));
        }
        if !n.seq.is_empty() {
            fm.push_str(&format!("seq: '{}'\n", n.seq));
        }
        v.write(&rel, &format!("{fm}---\n\n{}", n.body))?;
        // last edited a while after it was written, so lists read naturally
        let edited = created + Duration::days((n.ago / 6).min(40));
        let when = std::time::UNIX_EPOCH
            + std::time::Duration::from_secs(edited.and_hms_opt(20, 15, 0).unwrap().and_utc().timestamp().max(0) as u64);
        if let Ok(f) = std::fs::File::options().write(true).open(v.abs(&rel)) {
            let _ = f.set_modified(when);
        }
        v.index(&rel)?;
    }
    // templates for notes
    v.write("Templates/Book.md", "---\nfor: note\nicon: \"📚\"\n---\n\n**Author:** \n**Why I picked it up:** \n\n## Key ideas\n- \n\n## In my own words\n\n\n## Links\n- \n")?;
    v.write("Templates/Concept.md", "---\nfor: note\nicon: \"💡\"\n---\n\n**In one sentence:** \n\n## Why it matters\n\n\n## Example from my life\n\n\n## Related\n- \n")?;
    Ok(())
}

// ---------- collections and calendar ----------

fn collections(v: &Vault, today: NaiveDate) -> Result<()> {
    let t = seed::collection_templates();
    let books = modules::save(v, &t[0])?;
    let movies = modules::save(v, &t[1])?;
    let projects = modules::save(v, &t[3])?;
    let day = |ago: i64| ymd(today - Duration::days(ago));
    let rec = |m: &str, title: &str, vals: serde_json::Value| -> Result<()> {
        modules::record_create(v, m, title, vals.as_object().unwrap())?;
        Ok(())
    };
    let b = &books.id;
    rec(b, "Atomic Habits", json!({"author": "James Clear", "status": "Finished", "rating": 4, "genre": ["Self-help"], "pages": 320, "started": day(498), "finished": day(478), "notes": ["[[Atomic Habits]]"]}))?;
    rec(b, "Klara and the Sun", json!({"author": "Kazuo Ishiguro", "status": "Finished", "rating": 5, "genre": ["Fiction", "Sci-fi"], "pages": 303, "started": day(476), "finished": day(455)}))?;
    rec(b, "Make It Stick", json!({"author": "Peter Brown", "status": "Finished", "rating": 5, "genre": ["Non-fiction"], "pages": 336, "started": day(350), "finished": day(326), "notes": ["[[Spaced repetition]]"]}))?;
    rec(b, "The Remains of the Day", json!({"author": "Kazuo Ishiguro", "status": "Finished", "rating": 4, "genre": ["Fiction"], "pages": 258, "started": day(358), "finished": day(345)}))?;
    rec(b, "Four Thousand Weeks", json!({"author": "Oliver Burkeman", "status": "Finished", "rating": 5, "genre": ["Non-fiction"], "pages": 288, "started": day(250), "finished": day(229), "notes": ["[[Four Thousand Weeks]]"]}))?;
    rec(b, "Project Hail Mary", json!({"author": "Andy Weir", "status": "Finished", "rating": 5, "genre": ["Fiction", "Sci-fi"], "pages": 476, "started": day(200), "finished": day(176)}))?;
    rec(b, "A Philosophy of Software Design", json!({"author": "John Ousterhout", "status": "Finished", "rating": 4, "genre": ["Non-fiction"], "pages": 190, "started": day(126), "finished": day(104), "notes": ["[[A Philosophy of Software Design]]"]}))?;
    rec(b, "Piranesi", json!({"author": "Susanna Clarke", "status": "Finished", "rating": 5, "genre": ["Fiction", "Fantasy"], "pages": 272, "started": day(90), "finished": day(78)}))?;
    rec(b, "How to Take Smart Notes", json!({"author": "Sönke Ahrens", "status": "Reading", "genre": ["Non-fiction"], "pages": 176, "started": day(20), "notes": ["[[Atomic notes]]"]}))?;
    rec(b, "Noli Me Tángere", json!({"author": "José Rizal", "status": "Want to read", "genre": ["Fiction", "History"], "pages": 438}))?;
    rec(b, "Designing Data-Intensive Applications", json!({"author": "Martin Kleppmann", "status": "Want to read", "genre": ["Non-fiction"], "pages": 616}))?;
    rec(b, "The Midnight Library", json!({"author": "Matt Haig", "status": "Dropped", "rating": 2, "genre": ["Fiction"], "pages": 288, "started": day(300)}))?;
    let m = &movies.id;
    rec(m, "Past Lives", json!({"kind": "Movie", "status": "Watched", "rating": 5, "genre": ["Drama"], "year": 2023, "watched_on": day(470), "where": "Other"}))?;
    rec(m, "Spider-Man: Across the Spider-Verse", json!({"kind": "Movie", "status": "Watched", "rating": 5, "genre": ["Animation"], "year": 2023, "watched_on": day(352), "where": "Netflix"}))?;
    rec(m, "Severance", json!({"kind": "Show", "status": "Watched", "rating": 4, "genre": ["Thriller", "Sci-fi"], "year": 2022, "watched_on": day(190), "where": "Other"}))?;
    rec(m, "Perfect Days", json!({"kind": "Movie", "status": "Watched", "rating": 5, "genre": ["Drama"], "year": 2023, "watched_on": day(40), "where": "Cinema"}))?;
    rec(m, "The Bear", json!({"kind": "Show", "status": "Watching", "genre": ["Drama", "Comedy"], "year": 2022, "where": "Disney+"}))?;
    let p = &projects.id;
    rec(p, "Thesis", json!({"status": "In progress", "priority": "High", "area": "Uni", "start": day(330), "due": ymd(today + Duration::days(34)), "progress": 80}))?;
    rec(p, "Side project: life OS app", json!({"status": "In progress", "priority": "Medium", "area": "Personal", "start": day(63), "progress": 45, "related": ["[[Local-first software]]"]}))?;
    rec(p, "Run a 10K", json!({"status": "Done", "priority": "Medium", "area": "Health", "start": day(533), "due": day(96), "progress": 100, "related": ["[[Run]]"]}))?;
    rec(p, "Get an internship", json!({"status": "Done", "priority": "High", "area": "Work", "start": day(330), "due": day(268), "progress": 100}))?;
    rec(p, "Fundraiser logistics", json!({"status": "Blocked", "priority": "Low", "area": "Uni", "start": day(440), "progress": 30}))?;
    rec(p, "Half marathon", json!({"status": "Idea", "priority": "Low", "area": "Health"}))?;
    rec(p, "Prepare for the new job", json!({"status": "Planned", "priority": "Medium", "area": "Work", "due": ymd(today + Duration::days(50)), "progress": 10}))?;
    Ok(())
}

fn events(v: &Vault, today: NaiveDate) -> Result<()> {
    use calendar::Event;
    let monday = today - Duration::days(today.weekday().num_days_from_monday() as i64);
    let d = |n: i64| ymd(monday + Duration::days(n));
    let ev = |title: &str, date: String, start: Option<&str>, end: Option<&str>, repeat: Option<&str>, cal: &str, loc: &str| Event {
        title: title.into(), date, start: start.map(Into::into), end: end.map(Into::into), all_day: start.is_none(),
        repeat: repeat.map(Into::into), calendar: cal.into(), location: loc.into(), ..Default::default()
    };
    calendar::save(v, &ev("Thesis seminar", d(-28), Some("10:00"), Some("12:00"), Some("FREQ=WEEKLY;BYDAY=TU"), "Uni", "Room 304"))?;
    calendar::save(v, &ev("Run", d(-28), Some("06:00"), Some("06:45"), Some("FREQ=WEEKLY;BYDAY=MO,WE,SA"), "Personal", "Bay walk"))?;
    calendar::save(v, &ev("Gym", d(-28), Some("18:00"), Some("19:00"), Some("FREQ=WEEKLY;BYDAY=TU,TH"), "Personal", ""))?;
    calendar::save(v, &ev("Adviser meeting", d(2), Some("14:00"), Some("15:00"), None, "Uni", "Faculty office"))?;
    calendar::save(v, &ev("Defence rehearsal", d(4), Some("13:00"), Some("16:00"), None, "Uni", "Lab 2"))?;
    calendar::save(v, &ev("Coffee with Mia", d(5), Some("15:30"), Some("16:30"), None, "Personal", ""))?;
    calendar::save(v, &ev("Christmas Eve at Tita's", ymd(NaiveDate::from_ymd_opt(today.year(), 12, 24).unwrap_or(today)), None, None, None, "Personal", ""))?;
    calendar::save(v, &ev("Thesis defence", ymd(today + Duration::days(34)), Some("09:00"), Some("11:00"), None, "Uni", "AVR"))?;
    calendar::save(v, &ev("First day at the new job", ymd(today + Duration::days(60)), None, None, None, "Work", ""))?;
    calendar::save(v, &ev("10K race", ymd(today - Duration::days(96)), Some("05:00"), Some("07:00"), None, "Personal", "BGC"))?;
    Ok(())
}

/// Build the whole demo vault in `v` (an empty folder works best).
pub fn create(v: &Vault, today: NaiveDate) -> Result<()> {
    seed::ensure_defaults(v)?;
    let mut rng = Rng(0x5EED_1DEA_2026_0001);
    habits_and_checkins(v, today, &mut rng)?;
    journal_entries(v, today, &mut rng)?;
    notes(v, today)?;
    collections(v, today)?;
    events(v, today)?;
    // the idea engine is on, so "Thought this before" works from the start
    v.write_json("ideas.json", &json!({ "enabled": true }))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn demo_vault_has_a_long_consistent_history() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path()).unwrap();
        let today = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();
        create(&v, today).unwrap();
        let stats = journal::stats(&v, &ymd(today)).unwrap();
        assert!(stats.entries > 380, "{}", stats.entries);
        assert!(stats.best_streak >= 28 && stats.streak >= 28, "{} {}", stats.streak, stats.best_streak);
        let hs = habits::list(&v).unwrap();
        assert_eq!(hs.len(), 8);
        assert!(hs.iter().any(|h| h.archived));
        let counts = crate::notes::counts(&v).unwrap();
        assert_eq!(counts.total as usize, NOTES.len());
        // links between notes resolve (no note links to a missing title)
        let titles: std::collections::HashSet<String> =
            NOTES.iter().map(|n| n.title.to_lowercase()).chain(hs.iter().map(|h| h.name.to_lowercase())).collect();
        for n in NOTES {
            for l in n.body.split("[[").skip(1).filter_map(|s| s.split("]]").next()) {
                assert!(titles.contains(&l.to_lowercase()), "{} links to missing [[{l}]]", n.title);
            }
        }
    }
}
