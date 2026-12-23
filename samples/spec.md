# Nour Planner spec

## Screens
- home: #screen-home nav=[data-nav="home"]
- items: #screen-items nav=[data-nav="items"]
- settings: #screen-settings nav=[data-nav="settings"]

## Controls
- budget: #budget type=range screen=home
- name: #name type=text screen=home
- save: [data-primary] type=tap screen=home
- scroller: [data-scroll] type=scroll screen=home

## Locales
- primary: en
- secondary: ar

## Viewports
- phone: 390x844
- tablet: 768x1024
- desktop: 1440x900

## Destructive
- delete: [data-action="delete"] screen=items confirm=[data-action="confirm-delete"] cancel=[data-action="cancel-delete"] undo=[data-action="undo"]

## Persistence
- keys: gatehouse-sample-state
- first-run: [data-first-run]
- first-run-items: 0
- item: [data-item]
- add: [data-action="add"]
- theme-toggle: [data-action="theme"]

## Images
- photo: [data-photo]

## Empty state
- empty: [data-empty] screen=items next=[data-action="add-empty"]

## Primary action
- primary: [data-primary] screen=home

## Design tokens
- --bg: #FBF7EE
- --text: #1B1916
- --accent: #7A4A1F

## Expected console warnings
- none
