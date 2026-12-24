# Oroud — public surface (SPA, everything on /)

Single-page app: the views are `#view-home`, `#view-buyer`, `#view-seller`, `#view-about`,
`#view-contact`, `#view-privacy`, `#view-support`, `#view-terms`, switched in place.

## Session
- auth: [data-act="open-auth"][data-tab="login"] tap=1
- phone: input[name="phone"] text=$OUROUD_BUYER_PHONE
- password: input[name="password"] text=$OUROUD_BUYER_PASSWORD
- submit: input[name="password"] key=Enter

## Screens
- home: #offers

## Controls
- search: #search type=text screen=home

## Locales
- primary: ar

## Viewports
- phone: 390x844
- tablet: 768x1024
- small: 1024x768
- desktop: 1440x900
