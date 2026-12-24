# Dawak — guest journey (https://dawak-saas-production.up.railway.app)

Routes found on the live site (server-rendered titles):
- `/`        دواك — Dawak | دواك موجود… إحنا نوصلك بيه
- `/guest`   دخول كزائر — جولة في دواك          (guest search, no account)
- `/login/seeker`   دخول الباحث عن دواء — دواك   (login: loginPhone, loginPassword; register: regName, regPhone, regPassword)
- `/login/pharmacy` دخول الدكتور الصيدلي — دواك  (same form shape)

This spec judges the guest journey at `/guest`. It is a one-page journey: the screen has
no navigation, so it is judged where it is and no navigation is attempted.

## Screens
- guest: #q

## Controls
- search: #q type=text screen=guest

## Locales
- primary: ar

## Viewports
- phone: 390x844
- tablet: 768x1024
- small: 1024x768
- desktop: 1440x900
