# New client setup checklist

For the Silverback team. Do these in order. Budget about 30 minutes per site.

You'll need: the client's WordPress login, access to their Google Business Profile, their Google Ads account (under the Silverback MCC), and their GA4 property.

---

## 1. Create the client in Silverback Metrics

- [ ] **Clients → New client.** Enter business name, website, and default lead values (form lead $, call lead $).
- [ ] **Add site.** Enter the domain. Copy the **install snippet** and the **form webhook URL** (Jotform) or **Elementor webhook URL** from the Setup tab.
- [ ] **Invite the client.** Enter their email; they get a login link.

## 2. Website (Jotform or Elementor)

- [ ] Paste the snippet in the site header (Elementor → Custom Code → `<head>`, Code Snippets, WPCode "Header", or a GTM Custom HTML tag). Copy it from the client's Setup tab. Use this loader form, not a plain `<script src>` tag: SiteGround Optimizer's "Combine JavaScript" (and similar plugins) swallow a plain tag into their bundle, where it can't find its site key and silently does nothing.

  ```html
  <script>
  (function () {
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://silverbackmetrics.com/t.js?site=SITE_KEY';
    document.head.appendChild(s);
  })();
  </script>
  ```

- [ ] **Jotform (most clients).** The form must be embedded on a page of the site (iframe or Jotform embed code), not linked out to jotform.com, so the snippet can pass the visitor ID and UTMs into it.
  - [ ] Add Form Element → **Short Text**, label it `sb_vid`.
  - [ ] Field properties (gear) → **Advanced** tab → Field Details → **Unique Name** = `sb_vid` (the box in curly brackets, no `#`). Leave the locked **Field IDs** box (`#input_...`) alone.
  - [ ] Same tab: turn on **Hide Field**.
  - [ ] Optional backup: hidden fields with unique names `utm_source`, `utm_medium`, `utm_campaign`, `gclid`, `landing_page`, `referrer`.
  - [ ] **Settings → Integrations → WebHooks**: paste the form webhook URL from the Setup tab, then Complete Integration.
- [ ] **Elementor forms.** For **every** Elementor form (including popups):
  - [ ] Add a field, type **Hidden**. On its **Advanced** tab, set **ID** to `sb_data`.
  - [ ] **Actions After Submit → add Webhook.** Paste the Elementor webhook URL. Turn on **Advanced Data**.
  - [ ] Keep the **Email** action so the client still gets the normal notification.
- [ ] **GoHighLevel forms.** The form must be embedded on a page of the site (GHL embed code or iframe).
  - [ ] Settings → Custom Fields: add a Single Line contact field `sb_vid` (query key `sb_vid`).
  - [ ] Form Builder: add `sb_vid` to every form and tick **Hidden**.
  - [ ] Automation → Workflows: trigger **Form Submitted** (no filter), action **Webhook** (POST) to the form webhook URL from the Setup tab. Settings → **Allow re-entry** on. Publish.
  - [ ] The snippet passes the visitor ID and UTMs into every GHL form iframe; GHL's own attribution is the fallback.
- [ ] mHelpDesk iframe forms: see the notes for that client (Lift Rite).
- [ ] If the client runs **Google Ads lead forms**: Google Ads → Assets → Lead form → open the form → Lead delivery → Webhook integration. Paste the Google Ads lead form URL and key from the Setup tab, then click Send test data. The test lead appears under Leads as spam ("Google Ads test lead"). Answers to a question with "budget" in it show as a Budget column on the Leads tab, with a "Hide budgets under $40k" filter.
- [ ] Clear any cache plugin and CDN cache.

## 3. Google Analytics 4

- [ ] In GA4 **Admin → Property access management**, add the Silverback service account email as **Viewer**.
- [ ] In Silverback Metrics, enter the **property ID** (numbers, from Admin → Property details) and the **measurement ID** (`G-XXXXXXX`).
- [ ] Same for **Search Console**: add the service account as a **Full** user on the property, then enter the property URL.

## 4. Google Business Profile

- [ ] Make sure Silverback's Google account is a **Manager** on the profile.
- [ ] Set the **website** link to:
  `https://CLIENTSITE.com/?utm_source=google&utm_medium=gbp&utm_campaign=gbp-listing`
- [ ] If there's an **appointment** link:
  `https://CLIENTSITE.com/contact/?utm_source=google&utm_medium=gbp&utm_campaign=gbp-appointment`
- [ ] Any **post** buttons: use the UTM builder in the app (`utm_campaign=gbp-post`).
- [ ] In Silverback Metrics, pick the profile from the GBP list to connect it.

## 5. Google Ads

- [ ] Account is linked under the Silverback **MCC**.
- [ ] **Admin → Account settings → Auto-tagging: ON.**
- [ ] **Account settings → Tracking → Final URL suffix:**
  ```
  utm_source=google&utm_medium=cpc&utm_campaign={campaignid}&utm_content={creative}&utm_term={keyword}
  ```
- [ ] In Silverback Metrics, pick the customer ID from the Ads list to connect it.

## 6. Rankings and heat map (optional per client)

- [ ] Add 5 to 15 keywords.
- [ ] Confirm the GBP listing match (the app looks it up by business name and address; confirm it picked the right one).
- [ ] Set the heat map grid (default 7x7, 5 miles) and frequency (default monthly).

## 7. Verify (do not skip)

- [ ] Open the site in a private window with `?utm_source=test&utm_medium=test&utm_campaign=setup-check` on the URL.
- [ ] Click to another page, then submit each form with the name "TEST Silverback".
- [ ] Open **Verify** for the site in Silverback Metrics. Every line should be green:
  - Snippet seen in the last 24 hours
  - Tracking field found on a form (a Jotform embed or an Elementor `sb_data` field)
  - Test lead received **with** source `test / test / setup-check`
  - GA4 and Search Console return data
  - Ads auto-tagging on and Final URL suffix set
  - GBP website link has UTMs
- [ ] Mark the test leads as **Spam** so they don't count.
- [ ] Tell the client their dashboard is live.
