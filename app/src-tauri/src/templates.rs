//! More ready-made collections for "New collection", by purpose: money, work,
//! study, projects, health and life, media. Each has a category for the
//! picker and a few example records for its preview (and, if you want them,
//! to start with). Everything stays editable in the builder.

use serde_json::{json, Value as Json};

const GRAY: &str = "#9b9aa2";
const BLUE: &str = "#7aa7e8";
const GREEN: &str = "#7cc79a";
const ROSE: &str = "#e87a8f";
const AMBER: &str = "#e8a25c";
const VIOLET: &str = "#a98ae8";
const TEAL: &str = "#5cc8c0";
const GOLD: &str = "#e2b93b";

fn o(list: &[(&str, &str)]) -> Json {
    Json::Array(list.iter().map(|(v, c)| json!({"value": v, "color": c})).collect())
}

/// Example records as {"title", "values"}.
fn ex(rows: &[(&str, Json)]) -> Json {
    Json::Array(rows.iter().map(|(t, v)| json!({"title": t, "values": v})).collect())
}

/// Category for the picker, by template name (for the templates defined in seed.rs).
pub fn category_of(name: &str) -> &'static str {
    match name {
        "Books" | "Movies & Shows" | "Anime" | "Manga" | "Games" | "Music" | "Podcasts" => "Media and hobbies",
        "Projects" => "Projects and tasks",
        _ => "Other",
    }
}

/// Example records for the templates defined in seed.rs.
pub fn examples_of(name: &str) -> Json {
    match name {
        "Books" => ex(&[
            ("Atomic Habits", json!({"author": "James Clear", "status": "Finished", "rating": 4, "genre": ["Self-help"], "pages": 320})),
            ("Project Hail Mary", json!({"author": "Andy Weir", "status": "Reading", "rating": 5, "genre": ["Sci-fi"], "pages": 476})),
            ("Piranesi", json!({"author": "Susanna Clarke", "status": "Want to read", "genre": ["Fantasy"], "pages": 272})),
        ]),
        "Movies & Shows" => ex(&[
            ("Past Lives", json!({"kind": "Movie", "status": "Watched", "rating": 5, "year": 2023})),
            ("Severance", json!({"kind": "Show", "status": "Watching", "rating": 4, "year": 2022})),
            ("Perfect Days", json!({"kind": "Movie", "status": "Watchlist", "year": 2023})),
        ]),
        "Anime" => ex(&[
            ("Frieren: Beyond Journey's End", json!({"status": "Completed", "episodes_watched": 28, "episodes": 28, "rating": 5})),
            ("Spy x Family", json!({"status": "Watching", "episodes_watched": 9, "episodes": 25, "rating": 4})),
        ]),
        "Projects" => ex(&[
            ("Thesis", json!({"status": "In progress", "priority": "High", "area": "Uni", "progress": 60})),
            ("Redo the website", json!({"status": "Planned", "priority": "Medium", "area": "Personal", "progress": 0})),
            ("Run a 10K", json!({"status": "Done", "priority": "Low", "area": "Health", "progress": 100})),
        ]),
        "Manga" => ex(&[
            ("Frieren: Beyond Journey's End", json!({"author": "Kanehito Yamada", "status": "Reading", "kind": "Manga", "chapters_read": 120})),
            ("Vagabond", json!({"author": "Takehiko Inoue", "status": "On hold", "kind": "Manga", "chapters_read": 200, "chapters": 327})),
        ]),
        "Games" => ex(&[
            ("Hollow Knight", json!({"developer": "Team Cherry", "status": "Finished", "platform": "Switch", "hours": 41, "rating": 5})),
            ("Stardew Valley", json!({"developer": "ConcernedApe", "status": "Playing", "platform": "PC", "hours": 63})),
        ]),
        "Music" => ex(&[
            ("Blonde", json!({"artist": "Frank Ocean", "status": "On repeat", "kind": "Album", "year": 2016, "rating": 5})),
            ("Abbey Road", json!({"artist": "The Beatles", "status": "Listened", "kind": "Album", "year": 1969, "rating": 4})),
        ]),
        _ => json!([]),
    }
}

/// The templates added by purpose. `today` sets example dates.
pub fn extra(today: chrono::NaiveDate) -> Vec<Json> {
    let d = |days: i64| (today - chrono::Duration::days(days)).format("%Y-%m-%d").to_string();
    let ahead = |days: i64| (today + chrono::Duration::days(days)).format("%Y-%m-%d").to_string();
    vec![
        // ---------- money ----------
        json!({
            "name": "Budget", "icon": "💰", "color": GREEN, "category": "Money",
            "description": "Every income and expense, with totals by month, category and account.",
            "fields": [
                {"key": "date", "name": "Date", "type": "date"},
                {"key": "amount", "name": "Amount", "type": "number"},
                {"key": "flow", "name": "Type", "type": "select", "options": o(&[("Expense", ROSE), ("Income", GREEN), ("Transfer", GRAY)])},
                {"key": "category", "name": "Category", "type": "select", "options": o(&[("Food", AMBER), ("Transport", BLUE), ("Rent", VIOLET), ("Bills", TEAL), ("Shopping", ROSE), ("Fun", GOLD), ("Health", GREEN), ("Salary", GREEN), ("Other", GRAY)])},
                {"key": "account", "name": "Account", "type": "select", "options": o(&[("Cash", GREEN), ("GCash", BLUE), ("Bank", VIOLET), ("Credit card", ROSE)])},
                {"key": "recurring", "name": "Recurring", "type": "checkbox"}
            ],
            "views": [
                {"id": "month", "name": "This month", "type": "table", "groupBy": "flow", "sortBy": "date", "sortDesc": true, "fields": ["date", "amount", "category", "account"],
                 "filters": [{"field": "date", "op": "this_month", "value": ""}], "totals": {"amount": "sum"}},
                {"id": "spend", "name": "Spending by category", "type": "table", "groupBy": "category", "sortBy": "date", "sortDesc": true, "fields": ["date", "amount", "account"],
                 "filters": [{"field": "flow", "op": "is", "value": "Expense"}, {"field": "date", "op": "this_month", "value": ""}], "totals": {"amount": "sum"}},
                {"id": "months", "name": "By month", "type": "table", "groupBy": "date", "sortBy": "date", "sortDesc": true, "fields": ["date", "amount", "flow", "category"], "totals": {"amount": "sum"}},
                {"id": "accounts", "name": "By account", "type": "board", "groupBy": "account", "fields": ["amount", "category", "date"], "totals": {"amount": "sum"}}
            ],
            "template": "",
            "examples": ex(&[
                ("Salary", json!({"date": d(15), "amount": 32000, "flow": "Income", "category": "Salary", "account": "Bank", "recurring": true})),
                ("Rent", json!({"date": d(14), "amount": 9000, "flow": "Expense", "category": "Rent", "account": "Bank", "recurring": true})),
                ("Groceries", json!({"date": d(5), "amount": 1840, "flow": "Expense", "category": "Food", "account": "GCash"})),
                ("Jeep and MRT", json!({"date": d(3), "amount": 260, "flow": "Expense", "category": "Transport", "account": "Cash"})),
                ("Internet", json!({"date": d(2), "amount": 1699, "flow": "Expense", "category": "Bills", "account": "GCash", "recurring": true}))
            ])
        }),
        json!({
            "name": "Subscriptions", "icon": "🔁", "color": VIOLET, "category": "Money",
            "description": "What you pay for regularly, what it costs a month, and when it renews.",
            "fields": [
                {"key": "monthly", "name": "Cost per month", "type": "number"},
                {"key": "cycle", "name": "Billing", "type": "select", "options": o(&[("Monthly", BLUE), ("Yearly", VIOLET), ("Weekly", AMBER)])},
                {"key": "next", "name": "Next payment", "type": "date"},
                {"key": "category", "name": "Category", "type": "select", "options": o(&[("Streaming", ROSE), ("Music", GREEN), ("Software", BLUE), ("Cloud", TEAL), ("Fitness", AMBER), ("Other", GRAY)])},
                {"key": "status", "name": "Status", "type": "status", "options": o(&[("Active", GREEN), ("Trial", AMBER), ("Cancelled", GRAY)])},
                {"key": "link", "name": "Manage at", "type": "url"}
            ],
            "views": [
                {"id": "active", "name": "Active", "type": "table", "sortBy": "next", "fields": ["monthly", "cycle", "next", "category"],
                 "filters": [{"field": "status", "op": "is_not", "value": "Cancelled"}], "totals": {"monthly": "sum"}},
                {"id": "soon", "name": "Renewing soon", "type": "table", "sortBy": "next", "fields": ["next", "monthly", "cycle"], "filters": [{"field": "next", "op": "this_month", "value": ""}], "totals": {"monthly": "sum"}},
                {"id": "board", "name": "By status", "type": "board", "groupBy": "status", "fields": ["monthly", "next"], "totals": {"monthly": "sum"}}
            ],
            "template": "## Why I keep it\n\n\n## How to cancel\n\n",
            "examples": ex(&[
                ("Spotify", json!({"monthly": 169, "cycle": "Monthly", "next": ahead(6), "category": "Music", "status": "Active"})),
                ("Netflix", json!({"monthly": 549, "cycle": "Monthly", "next": ahead(12), "category": "Streaming", "status": "Active"})),
                ("iCloud 200 GB", json!({"monthly": 149, "cycle": "Monthly", "next": ahead(20), "category": "Cloud", "status": "Active"})),
                ("Gym membership", json!({"monthly": 1500, "cycle": "Monthly", "category": "Fitness", "status": "Cancelled"}))
            ])
        }),
        json!({
            "name": "Savings goals", "icon": "🐷", "color": TEAL, "category": "Money",
            "description": "What you're saving for, how much you have, and by when.",
            "fields": [
                {"key": "target", "name": "Target", "type": "number"},
                {"key": "saved", "name": "Saved", "type": "number"},
                {"key": "progress", "name": "Progress %", "type": "number"},
                {"key": "deadline", "name": "By", "type": "date"},
                {"key": "status", "name": "Status", "type": "status", "options": o(&[("Saving", BLUE), ("Paused", AMBER), ("Reached", GREEN)])}
            ],
            "views": [
                {"id": "all", "name": "Goals", "type": "table", "sortBy": "deadline", "fields": ["target", "saved", "progress", "deadline", "status"], "totals": {"target": "sum", "saved": "sum"}},
                {"id": "board", "name": "By status", "type": "board", "groupBy": "status", "fields": ["saved", "target", "deadline"], "totals": {"saved": "sum"}}
            ],
            "template": "## Why this matters\n\n\n## Deposits\n- \n",
            "examples": ex(&[
                ("Emergency fund", json!({"target": 100000, "saved": 62000, "progress": 62, "deadline": ahead(180), "status": "Saving"})),
                ("New laptop", json!({"target": 70000, "saved": 25000, "progress": 36, "deadline": ahead(120), "status": "Saving"})),
                ("Japan trip", json!({"target": 60000, "saved": 60000, "progress": 100, "status": "Reached"}))
            ])
        }),
        json!({
            "name": "Wishlist", "icon": "🎁", "color": ROSE, "category": "Money",
            "description": "Things you want, what they cost and how much you want them.",
            "fields": [
                {"key": "price", "name": "Price", "type": "number"},
                {"key": "priority", "name": "Want it", "type": "select", "options": o(&[("A lot", ROSE), ("Some", AMBER), ("Someday", GRAY)])},
                {"key": "bought", "name": "Bought", "type": "checkbox"},
                {"key": "link", "name": "Link", "type": "url"}
            ],
            "views": [
                {"id": "want", "name": "Still want", "type": "table", "sortBy": "priority", "fields": ["price", "priority", "link"], "filters": [{"field": "bought", "op": "empty", "value": ""}], "totals": {"price": "sum"}},
                {"id": "board", "name": "By how much", "type": "board", "groupBy": "priority", "fields": ["price"], "totals": {"price": "sum"}}
            ],
            "template": "",
            "examples": ex(&[
                ("Kindle Paperwhite", json!({"price": 8990, "priority": "A lot"})),
                ("Running shoes", json!({"price": 6500, "priority": "Some"})),
                ("Film camera", json!({"price": 15000, "priority": "Someday"}))
            ])
        }),
        // ---------- work and career ----------
        json!({
            "name": "CRM", "icon": "🤝", "color": BLUE, "category": "Work and career",
            "description": "Contacts and deals: a pipeline from lead to won, with follow-ups and deal value.",
            "fields": [
                {"key": "company", "name": "Company", "type": "text"},
                {"key": "role", "name": "Role", "type": "text"},
                {"key": "stage", "name": "Stage", "type": "status", "options": o(&[("Lead", GRAY), ("Contacted", BLUE), ("Meeting", VIOLET), ("Proposal", AMBER), ("Won", GREEN), ("Lost", ROSE)])},
                {"key": "value", "name": "Deal value", "type": "number"},
                {"key": "email", "name": "Email", "type": "text"},
                {"key": "phone", "name": "Phone", "type": "text"},
                {"key": "last", "name": "Last contacted", "type": "date"},
                {"key": "next", "name": "Next follow-up", "type": "date"},
                {"key": "source", "name": "Source", "type": "select", "options": o(&[("Referral", GREEN), ("Website", BLUE), ("Event", VIOLET), ("Cold", GRAY)])}
            ],
            "views": [
                {"id": "pipeline", "name": "Pipeline", "type": "board", "groupBy": "stage", "fields": ["company", "value", "next"], "totals": {"value": "sum"}},
                {"id": "follow", "name": "Follow up", "type": "table", "sortBy": "next", "fields": ["company", "stage", "next", "last", "email"], "filters": [{"field": "next", "op": "not_empty", "value": ""}]},
                {"id": "overdue", "name": "Overdue", "type": "table", "sortBy": "next", "fields": ["company", "stage", "next", "phone"], "filters": [{"field": "next", "op": "before_today", "value": ""}]},
                {"id": "all", "name": "All contacts", "type": "table", "sortBy": "company", "fields": ["company", "role", "stage", "value", "email", "phone"], "totals": {"value": "sum"}}
            ],
            "template": "## Context\n\n\n## Conversations\n- \n\n## Next step\n- [ ] \n",
            "examples": ex(&[
                ("Ana Reyes", json!({"company": "Bluewave Studio", "role": "Founder", "stage": "Proposal", "value": 85000, "last": d(4), "next": ahead(2), "source": "Referral"})),
                ("Marco Tan", json!({"company": "Kape Co.", "role": "Ops lead", "stage": "Meeting", "value": 40000, "last": d(9), "next": d(1), "source": "Event"})),
                ("Grace Lim", json!({"company": "Northpoint", "role": "CTO", "stage": "Won", "value": 120000, "last": d(20), "source": "Website"})),
                ("Ben Cruz", json!({"company": "Solo", "role": "Freelancer", "stage": "Lead", "next": ahead(7), "source": "Cold"}))
            ])
        }),
        json!({
            "name": "Job applications", "icon": "💼", "color": VIOLET, "category": "Work and career",
            "description": "Every application from saved to offer, with dates, salary and links.",
            "fields": [
                {"key": "company", "name": "Company", "type": "text"},
                {"key": "status", "name": "Status", "type": "status", "options": o(&[("Saved", GRAY), ("Applied", BLUE), ("Interview", VIOLET), ("Offer", GREEN), ("Rejected", ROSE)])},
                {"key": "applied", "name": "Applied on", "type": "date"},
                {"key": "salary", "name": "Salary", "type": "number"},
                {"key": "where", "name": "Setup", "type": "select", "options": o(&[("On-site", AMBER), ("Hybrid", TEAL), ("Remote", GREEN)])},
                {"key": "link", "name": "Posting", "type": "url"},
                {"key": "next", "name": "Next step", "type": "date"}
            ],
            "views": [
                {"id": "board", "name": "Pipeline", "type": "board", "groupBy": "status", "fields": ["company", "applied", "next"]},
                {"id": "all", "name": "All", "type": "table", "sortBy": "applied", "sortDesc": true, "fields": ["company", "status", "applied", "salary", "where"], "totals": {"salary": "avg"}}
            ],
            "template": "## About the role\n\n\n## Interview notes\n- \n\n## Questions to ask\n- \n",
            "examples": ex(&[
                ("Junior developer", json!({"company": "Fintech Co.", "status": "Offer", "applied": d(40), "salary": 45000, "where": "Hybrid"})),
                ("Software engineer I", json!({"company": "Logistics PH", "status": "Interview", "applied": d(14), "salary": 50000, "where": "Remote", "next": ahead(3)})),
                ("Frontend developer", json!({"company": "Agency", "status": "Applied", "applied": d(5), "where": "On-site"}))
            ])
        }),
        json!({
            "name": "Meeting notes", "icon": "🗒", "color": TEAL, "category": "Work and career",
            "description": "One page per meeting: who was there, what was decided, what to do next.",
            "fields": [
                {"key": "date", "name": "Date", "type": "date"},
                {"key": "kind", "name": "Type", "type": "select", "options": o(&[("1:1", BLUE), ("Team", VIOLET), ("Client", AMBER), ("Interview", TEAL)])},
                {"key": "people", "name": "Attendees", "type": "relation", "to": "any"},
                {"key": "project", "name": "Project", "type": "relation", "to": "any"},
                {"key": "done", "name": "Actions done", "type": "checkbox"}
            ],
            "views": [
                {"id": "recent", "name": "Recent", "type": "table", "sortBy": "date", "sortDesc": true, "fields": ["date", "kind", "people", "done"]},
                {"id": "open", "name": "Open actions", "type": "table", "sortBy": "date", "fields": ["date", "kind", "people"], "filters": [{"field": "done", "op": "empty", "value": ""}]},
                {"id": "months", "name": "By month", "type": "table", "groupBy": "date", "sortBy": "date", "sortDesc": true, "fields": ["date", "kind"]}
            ],
            "template": "## Agenda\n- \n\n## Notes\n\n\n## Decisions\n- \n\n## Action items\n- [ ] \n",
            "examples": ex(&[
                ("Weekly team sync", json!({"date": d(2), "kind": "Team", "done": true})),
                ("1:1 with my lead", json!({"date": d(6), "kind": "1:1"})),
                ("Kickoff with Bluewave", json!({"date": d(9), "kind": "Client"}))
            ])
        }),
        json!({
            "name": "Content calendar", "icon": "📣", "color": AMBER, "category": "Work and career",
            "description": "Posts, videos and articles from idea to published, by date and platform.",
            "fields": [
                {"key": "status", "name": "Status", "type": "status", "options": o(&[("Idea", GRAY), ("Drafting", BLUE), ("Scheduled", VIOLET), ("Published", GREEN)])},
                {"key": "platform", "name": "Platform", "type": "multi_select", "options": o(&[("Blog", TEAL), ("Instagram", ROSE), ("TikTok", VIOLET), ("YouTube", AMBER), ("LinkedIn", BLUE), ("Newsletter", GREEN)])},
                {"key": "date", "name": "Publish date", "type": "date"},
                {"key": "pillar", "name": "Topic", "type": "select", "options": o(&[("How-to", BLUE), ("Story", VIOLET), ("Behind the scenes", AMBER), ("Opinion", ROSE)])},
                {"key": "link", "name": "Link", "type": "url"}
            ],
            "views": [
                {"id": "board", "name": "Board", "type": "board", "groupBy": "status", "fields": ["platform", "date"]},
                {"id": "month", "name": "This month", "type": "table", "sortBy": "date", "fields": ["date", "status", "platform", "pillar"], "filters": [{"field": "date", "op": "this_month", "value": ""}]},
                {"id": "all", "name": "By month", "type": "table", "groupBy": "date", "sortBy": "date", "fields": ["date", "status", "platform"]}
            ],
            "template": "## Hook\n\n\n## Outline\n- \n\n## Call to action\n\n",
            "examples": ex(&[
                ("How I plan my week", json!({"status": "Published", "platform": ["Blog", "Newsletter"], "date": d(6), "pillar": "How-to"})),
                ("Desk setup tour", json!({"status": "Scheduled", "platform": ["YouTube"], "date": ahead(4), "pillar": "Behind the scenes"})),
                ("Why I quit to-do apps", json!({"status": "Drafting", "platform": ["LinkedIn"], "pillar": "Opinion"}))
            ])
        }),
        // ---------- study and knowledge ----------
        json!({
            "name": "Notebook", "icon": "📓", "color": BLUE, "category": "Study and knowledge",
            "description": "A page per lecture, reading or topic, filed by subject, with what still needs review.",
            "fields": [
                {"key": "subject", "name": "Subject", "type": "select", "options": o(&[("Math", BLUE), ("Science", TEAL), ("History", AMBER), ("Programming", VIOLET), ("Languages", ROSE), ("Other", GRAY)])},
                {"key": "date", "name": "Date", "type": "date"},
                {"key": "kind", "name": "Type", "type": "select", "options": o(&[("Lecture", BLUE), ("Reading", GREEN), ("Lab", AMBER), ("Summary", VIOLET), ("Exam prep", ROSE)])},
                {"key": "tags", "name": "Tags", "type": "multi_select", "options": o(&[("Important", ROSE), ("Confusing", AMBER), ("Formula", BLUE)])},
                {"key": "reviewed", "name": "Reviewed", "type": "checkbox"}
            ],
            "views": [
                {"id": "subjects", "name": "By subject", "type": "table", "groupBy": "subject", "sortBy": "date", "sortDesc": true, "fields": ["date", "kind", "tags", "reviewed"]},
                {"id": "recent", "name": "Recent", "type": "table", "sortBy": "date", "sortDesc": true, "fields": ["subject", "date", "kind"]},
                {"id": "review", "name": "Needs review", "type": "table", "sortBy": "date", "fields": ["subject", "date", "kind"], "filters": [{"field": "reviewed", "op": "empty", "value": ""}]},
                {"id": "board", "name": "Subjects board", "type": "board", "groupBy": "subject", "fields": ["kind", "date"]}
            ],
            "template": "## Key ideas\n- \n\n## Notes\n\n\n## Questions\n- \n\n## Summary in my own words\n\n",
            "examples": ex(&[
                ("Limits and continuity", json!({"subject": "Math", "date": d(3), "kind": "Lecture", "tags": ["Formula"], "reviewed": true})),
                ("Photosynthesis", json!({"subject": "Science", "date": d(5), "kind": "Reading"})),
                ("Recursion", json!({"subject": "Programming", "date": d(1), "kind": "Lab", "tags": ["Confusing"]})),
                ("The Philippine Revolution", json!({"subject": "History", "date": d(8), "kind": "Summary", "tags": ["Important"]}))
            ])
        }),
        json!({
            "name": "Courses", "icon": "🎓", "color": VIOLET, "category": "Study and knowledge",
            "description": "Your subjects by term, with units, schedule, professor and grade.",
            "fields": [
                {"key": "term", "name": "Term", "type": "select", "options": o(&[("1st sem", BLUE), ("2nd sem", VIOLET), ("Summer", AMBER)])},
                {"key": "units", "name": "Units", "type": "number"},
                {"key": "schedule", "name": "Schedule", "type": "text"},
                {"key": "professor", "name": "Professor", "type": "text"},
                {"key": "grade", "name": "Grade", "type": "number"},
                {"key": "status", "name": "Status", "type": "status", "options": o(&[("Planned", GRAY), ("Taking", BLUE), ("Passed", GREEN), ("Dropped", ROSE)])}
            ],
            "views": [
                {"id": "term", "name": "By term", "type": "table", "groupBy": "term", "fields": ["units", "schedule", "professor", "grade", "status"], "totals": {"units": "sum", "grade": "avg"}},
                {"id": "board", "name": "By status", "type": "board", "groupBy": "status", "fields": ["units", "term"], "totals": {"units": "sum"}}
            ],
            "template": "## Syllabus\n\n\n## Requirements\n- [ ] \n",
            "examples": ex(&[
                ("Data Structures", json!({"term": "1st sem", "units": 3, "schedule": "TTh 9:00", "professor": "Dr. Santos", "grade": 1.5, "status": "Passed"})),
                ("Operating Systems", json!({"term": "1st sem", "units": 3, "schedule": "MW 13:00", "professor": "Prof. Lim", "grade": 1.75, "status": "Passed"})),
                ("Thesis 1", json!({"term": "2nd sem", "units": 3, "schedule": "F 10:00", "status": "Taking"}))
            ])
        }),
        json!({
            "name": "Assignments", "icon": "✏️", "color": AMBER, "category": "Study and knowledge",
            "description": "Homework and projects by due date, with priority and the grade you got.",
            "fields": [
                {"key": "course", "name": "Course", "type": "text"},
                {"key": "due", "name": "Due", "type": "date"},
                {"key": "status", "name": "Status", "type": "status", "options": o(&[("To do", GRAY), ("Doing", BLUE), ("Submitted", GREEN), ("Late", ROSE)])},
                {"key": "priority", "name": "Priority", "type": "select", "options": o(&[("High", ROSE), ("Medium", AMBER), ("Low", GRAY)])},
                {"key": "score", "name": "Score", "type": "number"}
            ],
            "views": [
                {"id": "board", "name": "Board", "type": "board", "groupBy": "status", "fields": ["course", "due", "priority"]},
                {"id": "week", "name": "Due this week", "type": "table", "sortBy": "due", "fields": ["course", "due", "status", "priority"], "filters": [{"field": "due", "op": "this_week", "value": ""}]},
                {"id": "all", "name": "All by due date", "type": "table", "sortBy": "due", "fields": ["course", "due", "status", "score"], "totals": {"score": "avg"}}
            ],
            "template": "## Instructions\n\n\n## Plan\n- [ ] \n",
            "examples": ex(&[
                ("Problem set 4", json!({"course": "Data Structures", "due": ahead(2), "status": "Doing", "priority": "High"})),
                ("Lab report: processes", json!({"course": "Operating Systems", "due": ahead(5), "status": "To do", "priority": "Medium"})),
                ("Essay draft", json!({"course": "Ethics", "due": d(3), "status": "Submitted", "score": 92}))
            ])
        }),
        json!({
            "name": "Research papers", "icon": "📄", "color": TEAL, "category": "Study and knowledge",
            "description": "Papers to read, read and cited, with authors, year and your notes.",
            "fields": [
                {"key": "authors", "name": "Authors", "type": "text"},
                {"key": "year", "name": "Year", "type": "number"},
                {"key": "venue", "name": "Published in", "type": "text"},
                {"key": "status", "name": "Status", "type": "status", "options": o(&[("To read", GRAY), ("Reading", BLUE), ("Read", GREEN), ("Cited", VIOLET)])},
                {"key": "topic", "name": "Topic", "type": "multi_select", "options": o(&[("Methods", BLUE), ("Background", TEAL), ("Results", GREEN), ("Related work", AMBER)])},
                {"key": "link", "name": "Link", "type": "url"},
                {"key": "notes", "name": "My notes", "type": "relation", "to": "notes"}
            ],
            "views": [
                {"id": "board", "name": "Reading", "type": "board", "groupBy": "status", "fields": ["authors", "year"]},
                {"id": "all", "name": "All", "type": "table", "sortBy": "year", "sortDesc": true, "fields": ["authors", "year", "venue", "status", "topic"]}
            ],
            "template": "## Question\n\n\n## Method\n\n\n## Findings\n- \n\n## How it helps my work\n\n",
            "examples": ex(&[
                ("Attention Is All You Need", json!({"authors": "Vaswani et al.", "year": 2017, "venue": "NeurIPS", "status": "Cited", "topic": ["Background"]})),
                ("Local-first software", json!({"authors": "Kleppmann et al.", "year": 2019, "venue": "Onward!", "status": "Read", "topic": ["Related work"]}))
            ])
        }),
        // ---------- projects and tasks ----------
        json!({
            "name": "Tasks", "icon": "✅", "color": GREEN, "category": "Projects and tasks",
            "description": "A to-do list with due dates, priority and project, on a board or by date.",
            "fields": [
                {"key": "status", "name": "Status", "type": "status", "options": o(&[("To do", GRAY), ("Doing", BLUE), ("Waiting", AMBER), ("Done", GREEN)])},
                {"key": "due", "name": "Due", "type": "date"},
                {"key": "priority", "name": "Priority", "type": "select", "options": o(&[("High", ROSE), ("Medium", AMBER), ("Low", GRAY)])},
                {"key": "project", "name": "Project", "type": "relation", "to": "any"},
                {"key": "minutes", "name": "Estimate (min)", "type": "number"}
            ],
            "views": [
                {"id": "board", "name": "Board", "type": "board", "groupBy": "status", "fields": ["due", "priority"], "totals": {"minutes": "sum"}},
                {"id": "today", "name": "Overdue", "type": "table", "sortBy": "due", "fields": ["due", "priority", "status"], "filters": [{"field": "due", "op": "before_today", "value": ""}, {"field": "status", "op": "is_not", "value": "Done"}]},
                {"id": "week", "name": "This week", "type": "table", "sortBy": "due", "fields": ["due", "priority", "status", "minutes"], "filters": [{"field": "due", "op": "this_week", "value": ""}], "totals": {"minutes": "sum"}},
                {"id": "all", "name": "All", "type": "table", "sortBy": "due", "fields": ["status", "due", "priority", "project"]}
            ],
            "template": "",
            "examples": ex(&[
                ("Reply to the adviser", json!({"status": "To do", "due": ahead(1), "priority": "High", "minutes": 15})),
                ("Book dentist", json!({"status": "Waiting", "due": ahead(3), "priority": "Low", "minutes": 5})),
                ("Draft chapter 3 intro", json!({"status": "Doing", "due": ahead(2), "priority": "High", "minutes": 90})),
                ("Pay internet bill", json!({"status": "Done", "due": d(2), "priority": "Medium", "minutes": 5}))
            ])
        }),
        json!({
            "name": "Goals", "icon": "🎯", "color": ROSE, "category": "Projects and tasks",
            "description": "Goals by timeframe and area of life, with progress you update.",
            "fields": [
                {"key": "timeframe", "name": "Timeframe", "type": "select", "options": o(&[("This quarter", BLUE), ("This year", VIOLET), ("Someday", GRAY)])},
                {"key": "area", "name": "Area", "type": "select", "options": o(&[("Health", GREEN), ("Career", BLUE), ("Money", GOLD), ("Relationships", ROSE), ("Learning", VIOLET)])},
                {"key": "progress", "name": "Progress %", "type": "number"},
                {"key": "status", "name": "Status", "type": "status", "options": o(&[("Not started", GRAY), ("On track", GREEN), ("Behind", AMBER), ("Done", BLUE), ("Dropped", ROSE)])},
                {"key": "deadline", "name": "By", "type": "date"}
            ],
            "views": [
                {"id": "area", "name": "By area", "type": "table", "groupBy": "area", "fields": ["timeframe", "progress", "status", "deadline"], "totals": {"progress": "avg"}},
                {"id": "board", "name": "By status", "type": "board", "groupBy": "status", "fields": ["area", "progress"]}
            ],
            "template": "## Why\n\n\n## How I'll know it's done\n\n\n## Milestones\n- [ ] \n",
            "examples": ex(&[
                ("Run a half marathon", json!({"timeframe": "This year", "area": "Health", "progress": 40, "status": "On track"})),
                ("Save six months of expenses", json!({"timeframe": "This year", "area": "Money", "progress": 62, "status": "On track"})),
                ("Read 24 books", json!({"timeframe": "This year", "area": "Learning", "progress": 30, "status": "Behind"}))
            ])
        }),
        // ---------- health and life ----------
        json!({
            "name": "Workouts", "icon": "🏃", "color": GREEN, "category": "Health and life",
            "description": "Each run, gym session or game, with time, distance and effort, totalled by month.",
            "fields": [
                {"key": "date", "name": "Date", "type": "date"},
                {"key": "kind", "name": "Type", "type": "select", "options": o(&[("Run", GREEN), ("Gym", AMBER), ("Cycling", BLUE), ("Sport", VIOLET), ("Yoga", TEAL), ("Walk", GRAY)])},
                {"key": "minutes", "name": "Minutes", "type": "number"},
                {"key": "km", "name": "Distance (km)", "type": "number"},
                {"key": "effort", "name": "Effort", "type": "rating"}
            ],
            "views": [
                {"id": "months", "name": "By month", "type": "table", "groupBy": "date", "sortBy": "date", "sortDesc": true, "fields": ["date", "kind", "minutes", "km", "effort"], "totals": {"minutes": "sum", "km": "sum", "effort": "avg"}},
                {"id": "week", "name": "This week", "type": "table", "sortBy": "date", "fields": ["date", "kind", "minutes", "km"], "filters": [{"field": "date", "op": "this_week", "value": ""}], "totals": {"minutes": "sum", "km": "sum"}},
                {"id": "type", "name": "By type", "type": "board", "groupBy": "kind", "fields": ["date", "minutes"], "totals": {"minutes": "sum"}}
            ],
            "template": "## How it felt\n\n",
            "examples": ex(&[
                ("Easy run", json!({"date": d(1), "kind": "Run", "minutes": 32, "km": 5.2, "effort": 2})),
                ("Upper body", json!({"date": d(2), "kind": "Gym", "minutes": 55, "effort": 4})),
                ("Long run", json!({"date": d(5), "kind": "Run", "minutes": 68, "km": 10.4, "effort": 4})),
                ("Badminton", json!({"date": d(6), "kind": "Sport", "minutes": 90, "effort": 3}))
            ])
        }),
        json!({
            "name": "Recipes", "icon": "🍳", "color": AMBER, "category": "Health and life",
            "description": "Recipes you cook or want to try, with time, cuisine and a photo.",
            "fields": [
                {"key": "cuisine", "name": "Cuisine", "type": "select", "options": o(&[("Filipino", AMBER), ("Japanese", ROSE), ("Italian", GREEN), ("Korean", VIOLET), ("Other", GRAY)])},
                {"key": "meal", "name": "Meal", "type": "multi_select", "options": o(&[("Breakfast", GOLD), ("Lunch", GREEN), ("Dinner", BLUE), ("Snack", ROSE)])},
                {"key": "minutes", "name": "Time (min)", "type": "number"},
                {"key": "rating", "name": "Rating", "type": "rating"},
                {"key": "tried", "name": "Cooked it", "type": "checkbox"},
                {"key": "photo", "name": "Photo", "type": "url"},
                {"key": "source", "name": "Source", "type": "url"}
            ],
            "views": [
                {"id": "gallery", "name": "Cookbook", "type": "gallery", "cover": "photo", "fields": ["cuisine", "minutes", "rating"]},
                {"id": "quick", "name": "Under 30 minutes", "type": "table", "sortBy": "minutes", "fields": ["cuisine", "minutes", "rating"], "filters": [{"field": "minutes", "op": "lt", "value": "31"}]},
                {"id": "all", "name": "All", "type": "table", "groupBy": "cuisine", "fields": ["meal", "minutes", "rating", "tried"]}
            ],
            "template": "## Ingredients\n- \n\n## Steps\n1. \n\n## Notes\n\n",
            "examples": ex(&[
                ("Chicken adobo", json!({"cuisine": "Filipino", "meal": ["Dinner"], "minutes": 50, "rating": 5, "tried": true})),
                ("Tamago sando", json!({"cuisine": "Japanese", "meal": ["Breakfast"], "minutes": 15, "rating": 4, "tried": true})),
                ("Aglio e olio", json!({"cuisine": "Italian", "meal": ["Lunch", "Dinner"], "minutes": 20}))
            ])
        }),
        json!({
            "name": "Travel", "icon": "✈️", "color": BLUE, "category": "Health and life",
            "description": "Trips from daydream to done, with dates, budget and what it really cost.",
            "fields": [
                {"key": "status", "name": "Status", "type": "status", "options": o(&[("Dreaming", GRAY), ("Planning", BLUE), ("Booked", VIOLET), ("Done", GREEN)])},
                {"key": "start", "name": "From", "type": "date"},
                {"key": "end", "name": "To", "type": "date"},
                {"key": "budget", "name": "Budget", "type": "number"},
                {"key": "spent", "name": "Spent", "type": "number"},
                {"key": "with", "name": "With", "type": "text"},
                {"key": "photo", "name": "Photo", "type": "url"}
            ],
            "views": [
                {"id": "board", "name": "Board", "type": "board", "groupBy": "status", "fields": ["start", "budget"], "totals": {"budget": "sum"}},
                {"id": "all", "name": "Trips", "type": "table", "sortBy": "start", "sortDesc": true, "fields": ["status", "start", "end", "budget", "spent", "with"], "totals": {"budget": "sum", "spent": "sum"}},
                {"id": "gallery", "name": "Memories", "type": "gallery", "cover": "photo", "fields": ["start", "with"], "filters": [{"field": "status", "op": "is", "value": "Done"}]}
            ],
            "template": "## Plan\n- \n\n## Packing\n- [ ] \n\n## Highlights\n\n",
            "examples": ex(&[
                ("Siargao", json!({"status": "Done", "start": d(200), "end": d(195), "budget": 25000, "spent": 28400, "with": "Friends"})),
                ("Japan in spring", json!({"status": "Planning", "start": ahead(110), "end": ahead(118), "budget": 90000, "with": "Family"})),
                ("Batanes", json!({"status": "Dreaming", "budget": 35000}))
            ])
        }),
        json!({
            "name": "Places to try", "icon": "📍", "color": ROSE, "category": "Health and life",
            "description": "Restaurants, cafés and spots: where, what kind, how pricey, and what you thought.",
            "fields": [
                {"key": "kind", "name": "Type", "type": "select", "options": o(&[("Restaurant", ROSE), ("Café", AMBER), ("Bar", VIOLET), ("Park", GREEN), ("Museum", BLUE)])},
                {"key": "area", "name": "Area", "type": "text"},
                {"key": "price", "name": "Price", "type": "select", "options": o(&[("₱", GREEN), ("₱₱", AMBER), ("₱₱₱", ROSE)])},
                {"key": "visited", "name": "Been there", "type": "checkbox"},
                {"key": "rating", "name": "Rating", "type": "rating"},
                {"key": "map", "name": "Map", "type": "url"}
            ],
            "views": [
                {"id": "todo", "name": "To try", "type": "table", "fields": ["kind", "area", "price"], "filters": [{"field": "visited", "op": "empty", "value": ""}]},
                {"id": "fav", "name": "Favourites", "type": "table", "sortBy": "rating", "sortDesc": true, "fields": ["kind", "area", "rating"], "filters": [{"field": "visited", "op": "not_empty", "value": ""}]},
                {"id": "board", "name": "By type", "type": "board", "groupBy": "kind", "fields": ["area", "price"]}
            ],
            "template": "## What to order\n\n\n## Notes\n\n",
            "examples": ex(&[
                ("Corner bakery", json!({"kind": "Café", "area": "Maginhawa", "price": "₱", "visited": true, "rating": 4})),
                ("Ramen place", json!({"kind": "Restaurant", "area": "BGC", "price": "₱₱"})),
                ("Art museum", json!({"kind": "Museum", "area": "Ermita", "price": "₱", "visited": true, "rating": 5}))
            ])
        }),
        json!({
            "name": "People", "icon": "👥", "color": VIOLET, "category": "Health and life",
            "description": "A personal CRM for friends and family: birthdays, how you met, when you last talked.",
            "fields": [
                {"key": "circle", "name": "Circle", "type": "select", "options": o(&[("Family", ROSE), ("Close friends", VIOLET), ("Friends", BLUE), ("Work", AMBER)])},
                {"key": "birthday", "name": "Birthday", "type": "date"},
                {"key": "last", "name": "Last talked", "type": "date"},
                {"key": "met", "name": "How we met", "type": "text"},
                {"key": "phone", "name": "Phone", "type": "text"}
            ],
            "views": [
                {"id": "circle", "name": "By circle", "type": "table", "groupBy": "circle", "sortBy": "last", "fields": ["birthday", "last", "met"]},
                {"id": "catch", "name": "Catch up", "type": "table", "sortBy": "last", "fields": ["circle", "last"]},
                {"id": "bday", "name": "Birthdays this month", "type": "table", "sortBy": "birthday", "fields": ["circle", "birthday", "phone"], "filters": [{"field": "birthday", "op": "this_month", "value": ""}]}
            ],
            "template": "## Things to remember\n- \n\n## Gift ideas\n- \n\n## Our conversations\n- \n",
            "examples": ex(&[
                ("Mia", json!({"circle": "Close friends", "last": d(3), "met": "First year org"})),
                ("Lola", json!({"circle": "Family", "last": d(10)})),
                ("Carlo", json!({"circle": "Work", "last": d(30), "met": "Internship buddy"}))
            ])
        }),
        json!({
            "name": "Gift ideas", "icon": "🎀", "color": GOLD, "category": "Health and life",
            "description": "Gifts for the people in your life, by occasion, with prices and what's bought.",
            "fields": [
                {"key": "for", "name": "For", "type": "text"},
                {"key": "occasion", "name": "Occasion", "type": "select", "options": o(&[("Birthday", ROSE), ("Christmas", GREEN), ("Anniversary", VIOLET), ("Just because", AMBER)])},
                {"key": "price", "name": "Price", "type": "number"},
                {"key": "status", "name": "Status", "type": "status", "options": o(&[("Idea", GRAY), ("Bought", BLUE), ("Given", GREEN)])},
                {"key": "link", "name": "Link", "type": "url"}
            ],
            "views": [
                {"id": "board", "name": "Board", "type": "board", "groupBy": "status", "fields": ["for", "price"], "totals": {"price": "sum"}},
                {"id": "occasion", "name": "By occasion", "type": "table", "groupBy": "occasion", "fields": ["for", "price", "status"], "totals": {"price": "sum"}}
            ],
            "template": "",
            "examples": ex(&[
                ("Film camera strap", json!({"for": "Mia", "occasion": "Birthday", "price": 900, "status": "Idea"})),
                ("Tea sampler", json!({"for": "Mom", "occasion": "Christmas", "price": 1500, "status": "Bought"})),
                ("Photo book", json!({"for": "Lola", "occasion": "Christmas", "price": 2200, "status": "Idea"}))
            ])
        }),
        // ---------- media ----------
        json!({
            "name": "Podcasts", "icon": "🎙", "color": VIOLET, "category": "Media and hobbies",
            "description": "Shows you follow and episodes worth remembering.",
            "fields": [
                {"key": "host", "name": "Host", "type": "text"},
                {"key": "status", "name": "Status", "type": "status", "options": o(&[("To try", GRAY), ("Following", BLUE), ("Finished", GREEN), ("Dropped", ROSE)])},
                {"key": "topic", "name": "Topic", "type": "multi_select", "options": o(&[("Tech", BLUE), ("Culture", VIOLET), ("Business", AMBER), ("Science", TEAL), ("Comedy", ROSE)])},
                {"key": "rating", "name": "Rating", "type": "rating"},
                {"key": "cover", "name": "Cover", "type": "url"},
                {"key": "link", "name": "Link", "type": "url"}
            ],
            "views": [
                {"id": "board", "name": "By status", "type": "board", "groupBy": "status", "fields": ["host", "rating"]},
                {"id": "wall", "name": "Covers", "type": "gallery", "cover": "cover", "fields": ["host", "rating"]},
                {"id": "all", "name": "All", "type": "table", "fields": ["host", "status", "topic", "rating"]}
            ],
            "template": "## Episodes worth remembering\n- \n",
            "examples": ex(&[
                ("Hard Fork", json!({"host": "Kevin Roose, Casey Newton", "status": "Following", "topic": ["Tech"], "rating": 4})),
                ("Radiolab", json!({"host": "Lulu Miller, Latif Nasser", "status": "Following", "topic": ["Science"], "rating": 5}))
            ])
        }),
    ]
}
