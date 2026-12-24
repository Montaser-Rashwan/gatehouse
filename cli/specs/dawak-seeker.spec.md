# Dawak — seeker journey (post-login /app)

Sign-in is part of the journey: the runner types into the site's own login form and taps
its own button. Credentials come from the environment, never from this file.

## Session
- phone: #loginPhone text=$DAWAK_SEEKER_PHONE
- password: #loginPassword text=$DAWAK_SEEKER_PASSWORD
- login: button.btn tap=1

## Screens
- app: #q

## Controls
- search: #q type=text screen=app

## Locales
- primary: ar

## Viewports
- phone: 390x844
- tablet: 768x1024
- small: 1024x768
- desktop: 1440x900
