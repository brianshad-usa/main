# Google reviews sync: setup

The site's Google rating (and review count, if a page ever shows it) comes from one file,
`data/google-reviews.json`. The GitHub Action `google-reviews-sync.yml` checks Google once a day and, when the
numbers change, updates that file and every page that shows them through an auto-merging pull request. Rules:
CONVENTIONS.md, "Google rating and review count".

## Nothing to set up to start

With no Places API key, the job reads the rating and count from the **Google Business Profile API**, using the
`GBP_*` repository secrets that `gbp-backfill.yml` already uses. That is Google's own figure for the profile.

## Optional: use the Google Places API instead

1. In the Google Cloud console, open the project you use for Google Maps Platform, or create one. It needs a billing
   account. One Place Details call a day is far inside Google's free monthly allowance.
2. Go to **APIs & Services → Library**, find **Places API (New)** and click **Enable**.
3. Go to **APIs & Services → Credentials → Create credentials → API key**.
   - Under **API restrictions**, choose **Restrict key** and select only **Places API (New)**.
   - Leave **Application restrictions** at **None**: GitHub's runners have no fixed IP address.
   - Optionally, cap the API's daily requests under **Quotas** (for example, 100 a day).
4. In GitHub, go to **brianshad-usa/main → Settings → Secrets and variables → Actions → New repository secret**:
   - **`GOOGLE_PLACES_API_KEY`**: the key from step 3.
   - **`GOOGLE_PLACE_ID`** (optional): `ChIJE0xLnq2ewoARH1TaLVS7CG4`. That is already the default in
     `data/google-reviews.json`, taken from the profile's "write a review" link, so you only need this secret if
     the listing ever changes. Google's Place ID Finder can confirm it:
     https://developers.google.com/maps/documentation/javascript/examples/places-placeid-finder
5. Test it: go to **Actions → Google Reviews Sync → Run workflow**, set `dry_run` = `true`, and run it.
   - The log should say `unchanged: Google shows 4.9 from 43 reviews (Google Places API (New))`, or "would update …".
   - Once the key is set, the job uses it. To go back to the Business Profile API, delete the secret.

Never put the key in a file: this repository is public. The job reads it only from the GitHub secret.

## What happens when …

| Situation | What the job does |
|---|---|
| A new review arrives | Opens a PR such as "Google reviews: 4.9 from 44 reviews", which merges itself once `guard` passes. Cloudflare then deploys. |
| The average changes | Same as a new review. |
| Google shows FEWER reviews (some were removed) | Changes nothing and fails the run, so GitHub emails you. Check the profile, then re-run with `accept_decrease` = `true`. |
| Google or the API errors | Changes nothing and fails the run. Pages keep the numbers in the data file. |

To update the numbers by hand, run `python google_reviews.py set --rating 4.9 --count 44` and open a PR.
`python google_reviews.py list` shows every copy on the site (file, line, value, and whether it is visible
text or a meta tag). `python google_reviews.py check` confirms they all match the data file.

## Showing the review count on a page

Write it as `N Google reviews`, for example "4.9 average from 43 Google reviews", then run
`python google_reviews.py stamp`. From then on the job keeps it current. Any other wording of our rating or count
fails site guard check 23 until it is changed to a known phrasing (`google_reviews.PHRASES`).
