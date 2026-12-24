# Dawak — pharmacy doctor journey (post-login /pharmacy/onboarding)

A newly registered pharmacy account lands on the verification flow; that is the screen
this spec judges. Sign-in is driven through the site's own form with credentials from
the environment.

## Session
- phone: #loginPhone text=$DAWAK_PHARMACY_PHONE
- password: #loginPassword text=$DAWAK_PHARMACY_PASSWORD
- login: button.btn tap=1

## Screens
- onboarding: select

## Locales
- primary: ar

## Viewports
- phone: 390x844
- tablet: 768x1024
- small: 1024x768
- desktop: 1440x900
