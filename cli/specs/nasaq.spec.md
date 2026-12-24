## Screens
- today: [aria-label="6 AM"],[aria-label="6:00"] nav=[role="tab"][aria-label="Today"],[role="tab"][aria-label="اليوم"]
- rooms: [aria-label="Add a room"],[aria-label="أضف غرفة"] nav=[role="tab"][aria-label="Rooms"],[role="tab"][aria-label="الغرف"]
- looks: [aria-label="Save this look"],[aria-label="احفظ التنسيقة"] nav=[role="tab"][aria-label="Looks"],[role="tab"][aria-label="التنسيقات"]
- plan: [aria-label="Shopping list"],[aria-label="قائمة الشراء"] nav=[role="tab"][aria-label="Plan"],[role="tab"][aria-label="الخطة"]
- room: [role="slider"][aria-label="Brightness"],[role="slider"][aria-label="السطوع"] nav=[role="tab"][aria-label="Rooms"],[role="tab"][aria-label="الغرف"]>[role="button"][aria-label="Living room"],[role="button"][aria-label="غرفة المعيشة"]
- search: input[aria-label="Search"],input[aria-label="بحث"] nav=[aria-label="Back"],[aria-label="رجوع"]>[role="tab"][aria-label="Today"],[role="tab"][aria-label="اليوم"]>[aria-label="Search"],[aria-label="بحث"]
- profile: [aria-label="App identity"],[aria-label="هوية التطبيق"] nav=[role="tab"][aria-label="Today"],[role="tab"][aria-label="اليوم"]>[aria-label="Profile & settings"],[aria-label="حسابي وإعداداتي"]

## Navigation
- back: [aria-label="Back"],[aria-label="رجوع"]

## Controls
- searchtext: input[aria-label="Search"],input[aria-label="بحث"] type=text screen=search
- brightness: [role="slider"][aria-label="Brightness"],[role="slider"][aria-label="السطوع"] type=range screen=room
- savelook: [aria-label="Save this look"],[aria-label="احفظ التنسيقة"] type=tap screen=looks

## Locales
- primary: ar
- secondary: en
- toggle-en: [aria-label="English"]
- toggle-ar: [aria-label="العربية"]
- setup-ar: [aria-label="تخطي"]>[aria-label="ابدأ"]>[aria-label="ابدأ من غير حساب"]
- setup-en: [aria-label="تخطي"]>[aria-label="English"]>[aria-label="Start"]>[aria-label="Start without an account"]

## Viewports
- phone: 390x844
- desktop: 1440x900

## Destructive
- delete: [aria-label="Delete room"],[aria-label="احذف الغرفة"] screen=room confirm=[aria-label="Delete"],[aria-label="حذف"] cancel=[aria-label="Cancel"],[aria-label="إلغاء"] undo=[aria-label="Undo"],[aria-label="تراجع"]

## Persistence
- keys: nasaq.preferences.v1, nasaq.rooms.v1, nasaq.plan.v1, nasaq.looks.v1
- first-run: [aria-label="كمّل"],[aria-label="Continue"]
- item: [role="button"][aria-label="Living room"],[role="button"][aria-label="غرفة المعيشة"]
- add: [aria-label="Add a room"],[aria-label="أضف غرفة"]

## Images
- photo: img[src*="/images/"]

## Design tokens
- --bg: #F4F1EA
