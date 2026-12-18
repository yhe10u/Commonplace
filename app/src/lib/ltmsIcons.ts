// The Commonplace icon set: original line icons drawn for Commonplace on a 24×24 grid,
// 1.75 stroke, round caps and joins, drawn in currentColor.
//
// Each icon has a name (stored as "ltms:<name>"), a label for search, the
// emojis it stands in for (so emojis already in your files show as Commonplace icons,
// and "Emoji" icon style can show a Commonplace icon as its emoji) and its closest
// Lucide icon (for the "Lucide" icon style).

export interface LtmsIcon { name: string; label: string; cat: string; emoji: string[]; lucide: string; svg: string }

const R: [string, string, string, string, string][] = [];
let cat = "";
const c = (name: string) => (cat = name);
/** name, label, emojis (space separated), Lucide name, inner SVG */
const i = (name: string, label: string, emoji: string, lucide: string, svg: string) => R.push([name, label, emoji, lucide, `${cat}|${svg}`]);

c("Writing & thinking");
i("journal", "Journal notebook diary", "📓 📔", "NotebookPen", '<rect x="5" y="3" width="14" height="18" rx="2.5"/><path d="M9 3v18M12.5 8h3.5M12.5 11.5h3.5"/>');
i("pen", "Pen write edit", "✍️ ✏️ 🖊 🖋", "PenLine", '<path d="M15.5 4.5l4 4L9 19l-5 1 1-5z"/><path d="M13.5 6.5l4 4"/>');
i("note", "Note page document memo", "📝 📄 🗒 📃", "FileText", '<path d="M7 3h7l4 4v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M14 3v4h4M8.5 12h7M8.5 16h4.5"/>');
i("book", "Book closed read", "📕 📗 📘 📙", "Book", '<path d="M5 18V6a3 3 0 0 1 3-3h11v15"/><path d="M19 18H8a1.5 1.5 0 0 0 0 3h11"/><path d="M9 7.5h6"/>');
i("book-open", "Book open reading", "📖", "BookOpen", '<path d="M3 5.5c3-1 6-1 9 1 3-2 6-2 9-1V19c-3-1-6-1-9 1-3-2-6-2-9-1z"/><path d="M12 6.5V20"/>');
i("books", "Books library shelf", "📚", "Library", '<rect x="3.5" y="4" width="4" height="16.5" rx="1"/><rect x="8.5" y="6.5" width="4" height="14" rx="1"/><path d="M14.3 7.8l3.4-.9 3.4 12.7-3.4.9z"/>');
i("bulb", "Idea lightbulb", "💡", "Lightbulb", '<path d="M9 17h6M10 20.5h4"/><path d="M8.5 14.5a6 6 0 1 1 7 0c-.6.5-.9 1.2-.9 2H9.4c0-.8-.3-1.5-.9-2z"/>');
i("brain", "Brain mind think learn", "🧠", "Brain", '<path d="M12 5.5a3 3 0 0 0-5.5 1.5 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 5.5 1.5z"/><path d="M12 5.5a3 3 0 0 1 5.5 1.5 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-5.5 1.5"/><path d="M12 5.5v13"/>');
i("sparkle", "Sparkle capture new magic", "✨", "Sparkles", '<path d="M11 3.5l1.8 5.2 5.2 1.8-5.2 1.8L11 17.5l-1.8-5.2L4 10.5l5.2-1.8z"/><path d="M18.5 15.5v5M16 18h5"/>');
i("quote", "Quote saying", "💭", "Quote", '<path d="M5 17.5c2.5 0 4.5-2 4.5-4.5V7.5H5V12h4.5"/><path d="M14.5 17.5c2.5 0 4.5-2 4.5-4.5V7.5h-4.5V12H19"/>');
i("chat", "Chat message talk", "💬 🗨", "MessageCircle", '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V17h0A1.5 1.5 0 0 1 4 15.5z"/>');
i("bookmark", "Bookmark save", "🔖", "Bookmark", '<path d="M7 3h10a1 1 0 0 1 1 1v17l-6-4-6 4V4a1 1 0 0 1 1-1z"/>');
i("tag", "Tag label", "🏷", "Tag", '<path d="M3.5 12.5v-8a1 1 0 0 1 1-1h8l8 8-9 9z"/><circle cx="8.5" cy="8.5" r="1.5"/>');
i("link", "Link chain url", "🔗", "Link", '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>');
i("pin", "Pin pushpin", "📌", "Pin", '<path d="M9 3.5h6M10 3.5v5L6.5 12v1.5h11V12L14 8.5v-5M12 13.5v7"/>');
i("paperclip", "Paperclip attach", "📎", "Paperclip", '<path d="M19.5 11.5l-7.3 7.3a5 5 0 0 1-7.1-7.1L12.5 4.3a3.3 3.3 0 0 1 4.7 4.7l-7.3 7.3a1.7 1.7 0 0 1-2.4-2.4l6.6-6.6"/>');
i("feather", "Feather quill poetry", "🪶", "Feather", '<path d="M20 4C14 4 8 8 7 17l-2.5 3.5"/><path d="M20 4c0 7-4.5 12.5-12.5 13.5M12.5 9.5l-2.5 1.5M15.5 11.5l-4 1.5"/>');
i("languages", "Languages translate words", "🔤 🗣", "Languages", '<path d="M3.5 18l4-11 4 11M5 14h5"/><path d="M13.5 6.5h7M17 5v1.5c0 4-2 7-4.5 8.5M15 10.5c1.2 2 3 3.5 5.5 4.5"/>');
i("newspaper", "Newspaper news article", "📰 🗞", "Newspaper", '<path d="M5 5h11v14a2 2 0 0 0 2 2H6a2 2 0 0 1-2-2V6a1 1 0 0 1 1-1z"/><path d="M16 9h3.5a.5.5 0 0 1 .5.5V19a2 2 0 0 1-4 0M7.5 9h5M7.5 12.5h5M7.5 16h3"/>');

c("Organise");
i("inbox", "Inbox tray", "📥 📨", "Inbox", '<path d="M3.5 13.5l2.6-7.8A1 1 0 0 1 7 5h10a1 1 0 0 1 .9.7l2.6 7.8V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><path d="M3.5 13.5H8l1.5 2.5h5l1.5-2.5h4.5"/>');
i("archive", "Archive box storage", "🗄 🗃 📦", "Archive", '<rect x="3" y="4" width="18" height="4.5" rx="1"/><path d="M5 8.5V19a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8.5M10 12.5h4"/>');
i("folder", "Folder files", "📁 📂 🗂", "Folder", '<path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>');
i("collection", "Collection cards stack database", "🗳", "GalleryVerticalEnd", '<rect x="4" y="9" width="16" height="11.5" rx="2.5"/><path d="M6.5 6h11M9 3h6"/>');
i("layers", "Layers stack", "🥞", "Layers", '<path d="M12 3.5l8.5 4.5-8.5 4.5L3.5 8z"/><path d="M3.5 12l8.5 4.5 8.5-4.5"/><path d="M3.5 16l8.5 4.5 8.5-4.5"/>');
i("checklist", "Checklist tasks to-do", "📋", "ListTodo", '<path d="M4 6.5L5.5 8l3-3M4 12.5L5.5 14l3-3M4 18.5L5.5 20l3-3M11.5 7h9M11.5 13h9M11.5 19h9"/>');
i("check", "Check done tick", "✔️ ✔", "Check", '<path d="M5 12.5l4.5 4.5L19 7.5"/>');
i("check-box", "Check box done complete", "✅ ☑️", "SquareCheck", '<rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/><path d="M8 12l3 3 5-6"/>');
i("habit", "Habit ring streak routine", "⭕", "CircleCheck", '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>');
i("kanban", "Board kanban columns project", "", "Kanban", '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><path d="M8 8v6M12 8v9M16 8v3"/>');
i("grid", "Grid heatmap table", "🔲", "Grid3x3", '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><path d="M9.2 3.5v17M14.8 3.5v17M3.5 9.2h17M3.5 14.8h17"/>');
i("chart-line", "Chart trend line graph growth", "📈", "ChartLine", '<path d="M3.5 19.5h17M5 15.5l4-4.5 3.5 3 6.5-7.5M15 6.5h4v4"/>');
i("chart-bar", "Chart bars statistics", "📊", "ChartColumn", '<path d="M3.5 20.5h17M7 17v-5M12 17V7M17 17V9"/>');
i("chart-pie", "Chart pie share budget", "🥧", "ChartPie", '<path d="M11 4a8.5 8.5 0 1 0 9 9h-9z"/><path d="M14 3.2A8.5 8.5 0 0 1 20.8 10H14z"/>');
i("calendar", "Calendar date month", "📅 🗓 📆", "Calendar", '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>');
i("calendar-check", "Calendar event done planned", "", "CalendarCheck", '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4M9 15l2 2 4-4"/>');
i("clock", "Clock time hour", "🕒 🕐 ⏰ 🕰", "Clock", '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>');
i("timer", "Timer stopwatch focus", "⏱ ⏲", "Timer", '<circle cx="12" cy="13.5" r="7"/><path d="M12 13.5V10M10 3h4M18 7l1.5-1.5"/>');
i("hourglass", "Hourglass waiting deadline", "⏳ ⌛", "Hourglass", '<path d="M6.5 3h11M6.5 21h11M7.5 3c0 4.5 4.5 6 4.5 9s-4.5 4.5-4.5 9M16.5 3c0 4.5-4.5 6-4.5 9s4.5 4.5 4.5 9"/>');
i("repeat", "Repeat recurring loop", "🔁 🔄", "Repeat", '<path d="M4 11V9.5A3.5 3.5 0 0 1 7.5 6H19M16 3l3 3-3 3"/><path d="M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H5M8 21l-3-3 3-3"/>');
i("bell", "Bell reminder notification", "🔔", "Bell", '<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>');
i("flag", "Flag milestone goal", "🚩 🏁", "Flag", '<path d="M5 21V4M5 4.5c4.5-2 7.5 2 14 0v9c-6.5 2-9.5-2-14 0"/>');
i("target", "Target goal aim focus", "🎯", "Target", '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>');
i("trophy", "Trophy win achievement", "🏆", "Trophy", '<path d="M7.5 4h9v5a4.5 4.5 0 0 1-9 0z"/><path d="M7.5 6h-3a3 3 0 0 0 3 4M16.5 6h3a3 3 0 0 1-3 4M12 13.5V17M9.5 17h5v3.5h-5z"/>');
i("medal", "Medal award", "🏅 🎖 🥇", "Medal", '<circle cx="12" cy="15" r="5"/><path d="M8.5 11.5L5.5 3h4l2.5 6M15.5 11.5L18.5 3h-4l-1.4 3.3"/>');
i("rocket", "Rocket launch startup", "🚀", "Rocket", '<path d="M12 15l-3-3c1.5-5 5-8.5 11-9-.5 6-4 9.5-8 12z"/><path d="M9 12H5.5l2-3.5h4M12 15v3.5l3.5-2v-4"/><path d="M6.5 17.5c-1 1-1.5 3-1.5 3s2-.5 3-1.5"/>');
i("star", "Star favourite rating", "⭐ 🌟", "Star", '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z"/>');
i("gem", "Gem diamond precious", "💎", "Gem", '<path d="M6.5 4h11L21 9l-9 11L3 9z"/><path d="M3 9h18M9.5 4L8 9l4 11 4-11-1.5-5"/>');
i("infinity", "Infinity forever", "♾", "Infinity", '<path d="M12 12c-2-2.7-3.5-4-5.5-4a4 4 0 0 0 0 8c2 0 3.5-1.3 5.5-4zm0 0c2 2.7 3.5 4 5.5 4a4 4 0 0 0 0-8c-2 0-3.5 1.3-5.5 4z"/>');
i("lock", "Lock private", "🔒 🔐", "Lock", '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5v-3a4 4 0 0 1 8 0v3"/>');
i("key", "Key password access", "🔑 🗝", "Key", '<circle cx="8" cy="15" r="4.5"/><path d="M11.2 11.8L20 3M16.5 6.5L19 9M14 9l2 2"/>');
i("shield", "Shield safety protect", "🛡", "Shield", '<path d="M12 3l7.5 3v5.5c0 4.5-3.2 8-7.5 9.5-4.3-1.5-7.5-5-7.5-9.5V6z"/>');
i("scale", "Scale balance law", "⚖️", "Scale", '<path d="M12 4v16.5M8 20.5h8M5 7.5h14M5 7.5l-2.5 6a2.5 2.5 0 0 0 5 0zM19 7.5l-2.5 6a2.5 2.5 0 0 0 5 0z"/>');

c("Health & body");
i("water", "Water drop drink hydrate", "💧 🚰", "Droplet", '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/><path d="M9 14.5a3 3 0 0 0 3 3"/>');
i("dumbbell", "Dumbbell gym strength workout", "🏋️ 🏋 💪", "Dumbbell", '<path d="M6.5 7v10M17.5 7v10M3.5 9.5v5M20.5 9.5v5M6.5 12h11"/>');
i("run", "Run runner jog cardio", "🏃 🏃‍♀️ 🏃‍♂️", "Footprints", '<circle cx="14.5" cy="4.5" r="1.8"/><path d="M6 11l3.5-3h4l2 3.5 3 1"/><path d="M11.5 8l-2 6 4 2.5V21"/><path d="M9.5 14L7 18H4"/>');
i("walk", "Walk steps footprints", "🚶 👣 🚶‍♀️", "Footprints", '<path d="M7.5 3.5c1.7 0 2.5 2 2.5 4.5s-.8 4-2.5 4S5 10.5 5 8s.8-4.5 2.5-4.5z"/><path d="M5.5 14.5h4V16a2 2 0 0 1-4 0z"/><path d="M16.5 7.5c1.7 0 2.5 2 2.5 4.5s-.8 4-2.5 4S14 14.5 14 12s.8-4.5 2.5-4.5z"/><path d="M14.5 18.5h4V20a2 2 0 0 1-4 0z"/>');
i("bike", "Bike cycling bicycle", "🚴 🚲", "Bike", '<circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16l4-7h6l2 7M10 9l3 7h5M9 6h3"/>');
i("swim", "Swim waves sea", "🏊 🌊", "Waves", '<path d="M3 7c1.5 0 1.5-1.5 3-1.5S7.5 7 9 7s1.5-1.5 3-1.5S13.5 7 15 7s1.5-1.5 3-1.5S19.5 7 21 7"/><path d="M3 12c1.5 0 1.5-1.5 3-1.5S7.5 12 9 12s1.5-1.5 3-1.5S13.5 12 15 12s1.5-1.5 3-1.5S19.5 12 21 12"/><path d="M3 17c1.5 0 1.5-1.5 3-1.5S7.5 17 9 17s1.5-1.5 3-1.5S13.5 17 15 17s1.5-1.5 3-1.5S19.5 17 21 17"/>');
i("meditate", "Meditate yoga calm mindfulness", "🧘 🧘‍♀️ 🧘‍♂️", "Flower2", '<circle cx="12" cy="5.5" r="2"/><path d="M12 9v4.5M7 11.5l5 2 5-2M5 18c2.5-1.5 4.5-2 7-2s4.5.5 7 2"/><path d="M8 18.5l4-1 4 1"/>');
i("sleep", "Sleep bed rest", "🛏 😴 🛌", "Bed", '<path d="M3 5v14M21 19v-5a3 3 0 0 0-3-3h-8v4M3 15h18"/><circle cx="6.5" cy="11.5" r="1.8"/>');
i("moon", "Moon night evening", "🌙 🌛 🌜", "Moon", '<path d="M19.5 14.5a8 8 0 0 1-10-10 8 8 0 1 0 10 10z"/>');
i("pill", "Pill medicine vitamins", "💊", "Pill", '<rect x="2.6" y="8.5" width="18.8" height="7" rx="3.5" transform="rotate(-45 12 12)"/><path d="M9.5 9.5l5 5"/>');
i("heart", "Heart love", "❤️ ♥️ 🧡 💛 💚 💙 💜 🖤 🤍", "Heart", '<path d="M12 20s-8-4.7-8-10.5A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 8 2.5C20 15.3 12 20 12 20z"/>');
i("pulse", "Pulse health heartbeat", "💓 🩺 ❤️‍🩹", "HeartPulse", '<path d="M3 12h4l2-5 4 10 2-5h6"/>');
i("smile", "Smile mood happy", "🙂 😊 😀 😄", "Smile", '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 14a4.5 4.5 0 0 0 7 0"/><circle cx="9" cy="10" r=".9"/><circle cx="15" cy="10" r=".9"/>');
i("phone-off", "No phone screen time digital detox", "📵", "PhoneOff", '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M4 4l16 16"/>');
i("broom", "Broom clean tidy chores", "🧹 🧽", "Brush", '<path d="M15 3l-4.5 9"/><path d="M8 11.5l6 3-2.5 6.5H5z"/><path d="M8 21l2-4"/>');
i("gratitude", "Gratitude pray thanks hands", "🙏", "HandHeart", '<path d="M11 3.5L8.5 11l-3 3.5V20M13 3.5l2.5 7.5 3 3.5V20M11 3.5c.6-.6 1.4-.6 2 0M11 3.5V14M13 3.5V14"/>');

c("Food & drink");
i("salad", "Salad healthy eating bowl", "🥗 🥙", "Salad", '<path d="M4 12h16a8 8 0 0 1-16 0z"/><path d="M8 12c0-2.5 1.5-4.5 4-5M12 12c.3-2.6 2-4.3 4.5-4.5M15.5 6c.5-1 1.5-1.5 2.5-1.5"/>');
i("apple", "Apple fruit", "🍎 🍏", "Apple", '<path d="M12 7.5c-1.5-1.3-6-1.8-6.5 3C5 15 8 20.5 10 20.5c1 0 1.2-.5 2-.5s1 .5 2 .5c2 0 5-5.5 4.5-10-.5-4.8-5-4.3-6.5-3z"/><path d="M12 7.5c0-2 1-3.5 3-4"/>');
i("coffee", "Coffee cup tea", "☕ 🍵", "Coffee", '<path d="M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z"/><path d="M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16M8.5 3.5V6M12 3.5V6"/>');
i("pot", "Cooking pot recipe", "🍳 🍲 🥘", "CookingPot", '<path d="M5 10h14v6a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z"/><path d="M3 10h18M10 6.5h4M12 6.5V10"/>');
i("utensils", "Utensils fork knife restaurant", "🍽 🍴", "Utensils", '<path d="M7 3v7a2 2 0 0 0 2 2v9M11 3v7a2 2 0 0 1-2 2M9 3v6"/><path d="M17 21V3c-2 1-3 4-3 7h3"/>');
i("pizza", "Pizza slice food", "🍕", "Pizza", '<path d="M12 21L4.5 5.5c4.8-2.2 10.2-2.2 15 0z"/><path d="M6 8.5c3.9-1.5 8.1-1.5 12 0"/><circle cx="11" cy="12" r="1"/><circle cx="14" cy="10.5" r=".8"/>');
i("glass", "Glass wine drink", "🍷 🥂 🍸", "Wine", '<path d="M8 3h8l-.5 5a3.5 3.5 0 0 1-7 0z"/><path d="M12 11.5V20M8.5 20.5h7"/>');

c("Nature & weather");
i("sun", "Sun day morning", "☀️ ☀ 🌞", "Sun", '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6L6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>');
i("sunrise", "Sunrise morning wake", "🌅 🌄", "Sunrise", '<path d="M5 16a7 7 0 0 1 14 0M3 19.5h18M12 3v4M9.5 5.5L12 3l2.5 2.5M5.6 9.6L7 11M18.4 9.6L17 11"/>');
i("cloud", "Cloud weather", "☁️ ⛅ 🌤", "Cloud", '<path d="M7 18.5a4.5 4.5 0 0 1-.5-9 6 6 0 0 1 11.3 1.5 3.75 3.75 0 0 1-.3 7.5z"/>');
i("umbrella", "Umbrella rain", "☂️ ☔ 🌧", "Umbrella", '<path d="M3 12a9 9 0 0 1 18 0z"/><path d="M12 12v6.5a2 2 0 0 1-4 0"/>');
i("snow", "Snowflake winter cold", "❄️ ☃️", "Snowflake", '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.5L12 6.5l2.5-2M9.5 19.5l2.5-2 2.5 2"/>');
i("bolt", "Bolt energy lightning power", "⚡", "Zap", '<path d="M13 3L5 13.5h6L10 21l9-11.5h-6z"/>');
i("flame", "Flame fire streak hot", "🔥", "Flame", '<path d="M12 21a6.5 6.5 0 0 0 6.5-6.5c0-4-3-6-4.5-10-1.5 2.5-2.5 3.5-4 4.5C8 7.5 7.5 6.5 7.5 5c-1.5 2-2 4.5-2 6.5A6.5 6.5 0 0 0 12 21z"/><path d="M12 18a2.5 2.5 0 0 0 2.5-2.5c0-1.5-1.2-2.5-2.5-4-1.3 1.5-2.5 2.5-2.5 4A2.5 2.5 0 0 0 12 18z"/>');
i("sprout", "Sprout grow seedling", "🌱", "Sprout", '<path d="M12 20.5V11"/><path d="M12 11C12 7 9.5 5 5 5c0 4 2.5 6 7 6z"/><path d="M12 13c0-3.5 2.5-5.5 7-5.5 0 3.5-2.5 5.5-7 5.5z"/>');
i("plant", "Plant pot houseplant garden", "🪴 🌵", "Flower", '<path d="M7 14h10l-1.3 6.2a1 1 0 0 1-1 .8H9.3a1 1 0 0 1-1-.8z"/><path d="M12 14V8"/><path d="M12 9.5C12 6.5 10 5 7 5c0 3 2 4.5 5 4.5zM12 8c0-3 2-4.5 5-4.5 0 3-2 4.5-5 4.5z"/>');
i("flower", "Flower tulip blossom anime", "🌸 🌷 🌺 🌼 💐", "Flower2", '<path d="M12 21v-8"/><path d="M7 4.5l2.5 2L12 4l2.5 2.5 2.5-2V9a5 5 0 0 1-10 0z"/><path d="M12 18c-2.5 0-4-1.5-4.5-3.5M12 18.5c2.2 0 3.8-1.3 4.3-3.3"/>');
i("leaf", "Leaf nature eco", "🍃 🌿 🍀 🍂", "Leaf", '<path d="M5 19C5 11 10 5 20 5c0 10-6 15-14 15"/><path d="M5 19.5c3-4 6-7 10-9.5"/>');
i("tree", "Tree forest park", "🌳 🌲", "TreeDeciduous", '<path d="M12 21v-6"/><path d="M12 3c3.5 0 6 2.7 6 6 0 3.5-2.7 6-6 6s-6-2.5-6-6c0-3.3 2.5-6 6-6z"/><path d="M12 15l-3-3M12 12.5l2.5-2.5"/>');
i("mountain", "Mountain hike outdoors", "⛰ 🏔 🗻", "Mountain", '<path d="M2.5 19.5l7-12 4 6.5 2.5-3.5 5.5 9z"/><path d="M7.4 11l2.1 1.5 1.6-1.2"/>');
i("paw", "Paw pet dog cat animal", "🐾 🐶 🐕", "PawPrint", '<circle cx="6.5" cy="10.5" r="1.8"/><circle cx="10" cy="6" r="1.8"/><circle cx="15" cy="6.5" r="1.8"/><circle cx="18" cy="11" r="1.8"/><path d="M12.5 12c-2.5 0-5 3.5-5 5.5 0 1.5 1.2 2.5 2.5 2.5 1 0 1.5-.5 2.5-.5s1.5.5 2.5.5c1.3 0 2.5-1 2.5-2.5 0-2-2.5-5.5-5-5.5z"/>');
i("cat", "Cat pet kitten", "🐱 🐈", "Cat", '<path d="M4.5 12.5V4l4 3.5h7l4-3.5v8.5a7.5 7.5 0 0 1-15 0z"/><path d="M9.5 12v.5M14.5 12v.5M11 15.5h2l-1 1z"/>');
i("fish", "Fish sea aquarium", "🐟 🐠", "Fish", '<path d="M2.5 12c3.5-5 9-6 13-3l4-3v12l-4-3c-4 3-9.5 2-13-3z"/><path d="M7 11v0"/>');

c("Work, study & money");
i("briefcase", "Briefcase work job career", "💼", "Briefcase", '<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M8.5 7V5.5A1.5 1.5 0 0 1 10 4h4a1.5 1.5 0 0 1 1.5 1.5V7M3 12.5h18M10.5 12.5V14h3v-1.5"/>');
i("graduation", "Graduation school course study", "🎓", "GraduationCap", '<path d="M2.5 9.5L12 5l9.5 4.5L12 14z"/><path d="M6.5 11.5V16c3.5 2.5 7.5 2.5 11 0v-4.5M21.5 9.5v5"/>');
i("flask", "Flask science research lab", "🧪 ⚗️ 🔬", "FlaskConical", '<path d="M9.5 3h5M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3"/><path d="M7.5 14.5h9"/>');
i("atom", "Atom physics science", "⚛️", "Atom", '<circle cx="12" cy="12" r="1.5"/><ellipse cx="12" cy="12" rx="9" ry="3.8"/><ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(120 12 12)"/>');
i("globe", "Globe world web language", "🌍 🌎 🌏 🌐", "Globe", '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.5 3.5 5.5 3.5 8.5s-1 6-3.5 8.5c-2.5-2.5-3.5-5.5-3.5-8.5s1-6 3.5-8.5z"/>');
i("laptop", "Laptop computer", "💻", "Laptop", '<rect x="5" y="5" width="14" height="10" rx="1.5"/><path d="M2.5 19h19l-1.5-4H4z"/>');
i("code", "Code programming dev", "🧑‍💻 👨‍💻 👩‍💻", "Code", '<path d="M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5M13.5 5l-3 14"/>');
i("terminal", "Terminal screen desktop", "🖥 ⌨️", "Terminal", '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M7 9.5l3 2.5-3 2.5M12.5 15H17"/>');
i("phone", "Phone mobile", "📱 📲", "Smartphone", '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>');
i("mail", "Mail email letter", "✉️ 📧 📩 💌", "Mail", '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3.5 7l8.5 6 8.5-6"/>');
i("megaphone", "Megaphone announce marketing content", "📣 📢", "Megaphone", '<path d="M4 10v4a1 1 0 0 0 1 1h2l9 4.5v-15L7 9H5a1 1 0 0 0-1 1z"/><path d="M7.5 15L9 20h2.5l-1-4.5M19 9.5a3 3 0 0 1 0 5"/>');
i("people", "People team contacts friends", "👥 👪 🫂", "Users", '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M15.5 4.8a3.5 3.5 0 0 1 0 6.4M18 14.2a6.5 6.5 0 0 1 3.5 5.8"/>');
i("person", "Person contact profile", "👤 🧑 👩 👨", "User", '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>');
i("handshake", "Handshake deal CRM partner", "🤝", "Handshake", '<path d="M2.5 11l3.5-4 3.5 1.5L12 7l3 1 2.5-1.5 4 4.5"/><path d="M6 13.5l4.5 4a1.4 1.4 0 0 0 2-2M10 15l2.5 2.5a1.4 1.4 0 0 0 2-2l-2-2M12.5 13.5L15 16a1.4 1.4 0 0 0 2-2L13 10l-2.5 2a1.6 1.6 0 0 1-2-2.3L12 7"/><path d="M2.5 11L6 14M21.5 11.5L17 14"/>');
i("coins", "Coins money savings", "💰 🪙", "Coins", '<circle cx="9" cy="9" r="5.5"/><path d="M14.2 7.3a5.5 5.5 0 1 1-6.9 6.9"/><path d="M9 6.8v4.4"/>');
i("banknote", "Banknote cash income", "💵 💶 💷 💴 💸", "Banknote", '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><circle cx="12" cy="12" r="2.5"/><path d="M6 9.5v0M18 14.5v0"/>');
i("wallet", "Wallet spending budget", "👛 👝", "Wallet", '<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H17v2.5"/><rect x="4" y="7.5" width="16" height="12" rx="2.5"/><path d="M15.5 13.5H20"/>');
i("card", "Card credit payment subscription", "💳", "CreditCard", '<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18M6.5 15h3"/>');
i("piggy", "Piggy bank savings goal", "🐷 🐖", "PiggyBank", '<path d="M18 11.5c.3-.8 1-1.5 2-1.5M5.5 9.5C7 7.5 9.5 6.5 12.5 6.5c4 0 6.5 2.5 6.5 5.5 0 1.8-.8 3.2-2 4.2V19h-2.5v-1.5h-4V19H8v-2.8A5.5 5.5 0 0 1 6 13H4v-3z"/><path d="M10.5 9.5h3"/><circle cx="8.5" cy="10.8" r=".6"/>');
i("receipt", "Receipt bill expense", "🧾", "Receipt", '<path d="M6 3h12v18l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5L6 21z"/><path d="M9 8h6M9 11.5h6M9 15h3.5"/>');
i("cart", "Cart shopping wishlist", "🛒 🛍", "ShoppingCart", '<path d="M3 4h2.5l2 11h10l2-7.5H6.5"/><circle cx="9" cy="19" r="1.5"/><circle cx="17" cy="19" r="1.5"/>');
i("gift", "Gift present birthday", "🎁 🎀 🎉", "Gift", '<rect x="3.5" y="8.5" width="17" height="4" rx="1"/><path d="M5 12.5V20h14v-7.5M12 8.5V20M12 8.5C10.5 5 7 4.5 7 6.5c0 1.5 2.5 2 5 2zM12 8.5c1.5-3.5 5-4 5-2 0 1.5-2.5 2-5 2z"/>');
i("scissors", "Scissors craft cut", "✂️", "Scissors", '<circle cx="6.5" cy="7" r="2.5"/><circle cx="6.5" cy="17" r="2.5"/><path d="M8.6 8.4L20 17M8.6 15.6L20 7"/>');
i("shirt", "Shirt clothes fashion", "👕 👗 👚", "Shirt", '<path d="M8.5 4L4 6.5l1.5 4 2-.5v10.5h9V10l2 .5 1.5-4L15.5 4c-.5 1.5-2 2.5-3.5 2.5S9 5.5 8.5 4z"/>');

c("Media & hobbies");
i("film", "Film movie clapper cinema", "🎬 🎞 🍿", "Clapperboard", '<rect x="3.5" y="9.5" width="17" height="10.5" rx="2"/><path d="M3.5 9.5V6a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v3.5M8 4l2.5 5.5M13.5 4L16 9.5"/>');
i("tv", "TV show series", "📺", "Tv", '<rect x="3" y="6" width="18" height="12.5" rx="2.5"/><path d="M8.5 21h7M9 2.5L12 6l3-3.5"/>');
i("ticket", "Ticket event show", "🎟 🎫", "Ticket", '<path d="M3.5 8a1 1 0 0 1 1-1h15a1 1 0 0 1 1 1v2.5a1.5 1.5 0 0 0 0 3V16a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-2.5a1.5 1.5 0 0 0 0-3z"/><path d="M14.5 7v2M14.5 11v2M14.5 15v2"/>');
i("headphones", "Headphones music album listen", "🎧", "Headphones", '<path d="M4 17v-5a8 8 0 0 1 16 0v5"/><rect x="3.5" y="13.5" width="4.5" height="7" rx="1.5"/><rect x="16" y="13.5" width="4.5" height="7" rx="1.5"/>');
i("music", "Music note song", "🎵 🎶 🎼", "Music", '<path d="M9 18V5.5l11-2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/><path d="M9 9.5l11-2"/>');
i("mic", "Microphone podcast voice", "🎙 🎤", "Mic", '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6"/>');
i("podcast", "Podcast radio broadcast", "📻", "Podcast", '<circle cx="12" cy="10" r="2.5"/><path d="M12 13.5v7M7.8 14.2a6 6 0 1 1 8.4 0M5.3 16.8a9.5 9.5 0 1 1 13.4 0"/>');
i("guitar", "Guitar instrument practice", "🎸 🎻 🎹 🥁", "Guitar", '<path d="M14 10l6-6M18 3l3 3"/><path d="M11.5 8.5c-1.5-.5-3 0-4 1-.8.8-.8 2 .2 2.6-1.8.1-3.4.8-4 2.3-1 2.4 1 5.4 3.6 5.6 1.8.1 3.3-1 3.8-3 .7.7 1.8.7 2.5 0 1-1 1.5-2.5 1-4z"/><circle cx="10" cy="14" r="1.2"/>');
i("camera", "Camera photo", "📷 📸", "Camera", '<path d="M4 8.5a2 2 0 0 1 2-2h2L9.5 4h5L16 6.5h2a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><circle cx="12" cy="13" r="3.5"/>');
i("palette", "Palette art paint design", "🎨", "Palette", '<path d="M12 3.5a8.5 8.5 0 0 0 0 17c1.3 0 2-.8 2-1.8 0-1.4-1.2-1.6-1.2-2.9 0-1 .8-1.8 1.8-1.8h2.2a3.7 3.7 0 0 0 3.7-3.7c0-3.6-3.8-6.8-8.5-6.8z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7.5" r="1"/><circle cx="14.5" cy="7.5" r="1"/>');
i("brush", "Brush paint draw", "🖌 🖍", "Paintbrush", '<path d="M19.5 3.5l-8 8"/><path d="M11.5 11.5c-2-.5-4 .5-4.5 2.5-.5 2-1.5 3.5-3.5 4 3 2 8 1.5 9-2 .3-1.5 0-3.5-1-4.5z"/>');
i("gamepad", "Gamepad games controller", "🎮 🕹", "Gamepad2", '<path d="M7 7h10a4.5 4.5 0 0 1 4.4 5.4l-.9 4.5a2.5 2.5 0 0 1-4.3 1.2L14 15.5h-4l-2.2 2.6a2.5 2.5 0 0 1-4.3-1.2l-.9-4.5A4.5 4.5 0 0 1 7 7z"/><path d="M7.5 10v3M6 11.5h3"/><circle cx="15.5" cy="10.5" r=".9"/><circle cx="17" cy="12.8" r=".9"/>');
i("dice", "Dice board games chance", "🎲 ♟", "Dices", '<rect x="4" y="4" width="16" height="16" rx="3.5"/><circle cx="8.5" cy="8.5" r="1"/><circle cx="15.5" cy="15.5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="15.5" cy="8.5" r="1"/><circle cx="8.5" cy="15.5" r="1"/>');

c("Places & travel");
i("house", "House home", "🏠 🏡", "House", '<path d="M4 10.5L12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z"/><path d="M9.5 20.5v-6h5v6"/>');
i("building", "Building city office", "🏢 🏙 🏛 🏫", "Building2", '<path d="M4 20.5V6a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v14.5M14 10h5a1 1 0 0 1 1 1v9.5M2.5 20.5h19"/><path d="M7.5 8.5h3M7.5 12h3M7.5 15.5h3M16.5 13.5h1M16.5 17h1"/>');
i("map", "Map trip route", "🗺", "Map", '<path d="M3.5 6.5l5-2 7 2.5 5-2v13l-5 2-7-2.5-5 2z"/><path d="M8.5 4.5v13M15.5 7v13"/>');
i("map-pin", "Map pin place location", "📍", "MapPin", '<path d="M12 21s-6.5-5.5-6.5-11a6.5 6.5 0 0 1 13 0c0 5.5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.5"/>');
i("compass", "Compass explore direction", "🧭", "Compass", '<circle cx="12" cy="12" r="8.5"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>');
i("plane", "Plane travel flight", "✈️ ✈ 🛫", "Plane", '<path d="M12 3c.9 0 1.5.8 1.5 2v4.5l7 4V16l-7-2v4.5l2.5 2V22L12 21l-4 1v-1.5l2.5-2V14l-7 2v-2.5l7-4V5c0-1.2.6-2 1.5-2z"/>');
i("car", "Car drive commute", "🚗 🚙 🚕", "Car", '<path d="M4 16.5V13l2-5a2 2 0 0 1 1.9-1.3h8.2A2 2 0 0 1 18 8l2 5v3.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M4 13h16"/><circle cx="7.5" cy="17.5" r="1.8"/><circle cx="16.5" cy="17.5" r="1.8"/>');
i("train", "Train transit commute", "🚆 🚇 🚄 🚌", "TrainFront", '<rect x="5.5" y="3" width="13" height="14" rx="3"/><path d="M5.5 10h13M9 21l1.5-4M15 21l-1.5-4"/><circle cx="9" cy="13.5" r=".8"/><circle cx="15" cy="13.5" r=".8"/>');
i("suitcase", "Suitcase luggage holiday", "🧳", "Luggage", '<rect x="4.5" y="7" width="15" height="12.5" rx="2.5"/><path d="M9 7V4.5h6V7M9 7v12.5M15 7v12.5M7.5 21.5v-2M16.5 21.5v-2"/>');
i("tent", "Tent camping outdoors", "⛺ 🏕", "Tent", '<path d="M2.5 20.5h19M4 20.5L12 5l8 15.5M12 5l-1.5-2.5M12 5l1.5-2.5M9 20.5l3-6 3 6"/>');

/** Every Commonplace icon, in picker order. */
export const LTMS_ICONS: LtmsIcon[] = R.map(([name, label, emoji, lucide, rest]) => {
  const at = rest.indexOf("|");
  return { name, label, emoji: emoji.split(" ").filter(Boolean), lucide, cat: rest.slice(0, at), svg: rest.slice(at + 1) };
});
export const LTMS_BY_NAME = new Map(LTMS_ICONS.map((x) => [x.name, x]));
/** Strip the variation selector so "☀️" and "☀" match. */
export const normEmoji = (s: string) => s.replace(/️/g, "").trim();
export const LTMS_BY_EMOJI = new Map<string, LtmsIcon>();
for (const x of LTMS_ICONS) for (const e of x.emoji) if (!LTMS_BY_EMOJI.has(normEmoji(e))) LTMS_BY_EMOJI.set(normEmoji(e), x);
export const LTMS_CATEGORIES = [...new Set(LTMS_ICONS.map((x) => x.cat))];
