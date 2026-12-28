package com.openmausbot.companion.ui

import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionJson
import com.openmausbot.companion.core.ConnectorCard
import kotlinx.serialization.builtins.ListSerializer

internal object MobileConnectorDirectory {
    val categories = linkedMapOf(
        "Productivity" to R.string.mobile_connect_productivity,
        "Developer tools" to R.string.mobile_connect_developer_tools,
        "Communication" to R.string.mobile_connect_communication,
        "Files" to R.string.mobile_connect_files,
        "Automation" to R.string.mobile_connect_automation,
        "Sales and CRM" to R.string.mobile_connect_sales_and_crm,
        "Design" to R.string.mobile_connect_design,
        "Social" to R.string.mobile_connect_social,
        "Finance" to R.string.mobile_connect_finance,
        "Marketing" to R.string.mobile_connect_marketing,
        "Analytics" to R.string.mobile_connect_analytics,
        "Other apps" to R.string.mobile_connect_other_apps,
    )
    private val slug = Regex("[A-Za-z0-9_-]{1,128}")

    private val webSlug = Regex("[a-z][a-z0-9_-]{0,84}")

    fun counterUrl(id: String): String? = when (id) {
        "printer", "pos", "kiotviet", "sapo" -> "https://app.startupbot.ai/#counter-$id"
        else -> null
    }

    fun featuredUrl(card: ConnectorCard, bundled: List<ConnectorCard>): String? {
        if (!webSlug.matches(card.slug) || bundled.singleOrNull { it.slug == card.slug } != card) return null
        return "https://app.startupbot.ai/#connect-${card.slug}"
    }

    fun bundled(text: String): List<ConnectorCard> =
        CompanionJson.decodeFromString(ListSerializer(ConnectorCard.serializer()), text)

    private val wordBoundary = Regex("""[^\p{L}\p{N}]+""")

    fun grouped(
        cards: List<ConnectorCard>, featured: List<ConnectorCard>, query: String,
        labels: Map<String, String>, exactShop: Boolean = false,
    ): Map<String, List<ConnectorCard>> {
        val terms = query.trim().split(Regex("\\s+")).filter { it.isNotBlank() }
        val curated = featured.associateBy { it.slug }
        val available = cards.filter { slug.matches(it.slug) && it.label.isNotBlank() }
        val unique = available.groupingBy { it.slug }.eachCount()
        val grouped = mutableMapOf<String, MutableList<ConnectorCard>>()
        for (card in available) {
            if (unique[card.slug] != 1) continue
            val tags = card.categories.orEmpty().ifEmpty { curated[card.slug]?.categories.orEmpty() }
            val category = categories.keys.firstOrNull { it in tags } ?: "Other apps"
            val details = listOf(card.blurb, category, labels[category].orEmpty()) + tags + tags.mapNotNull(labels::get)
            fun matches(term: String): Boolean {
                if (card.label.contains(term, true) || card.slug.contains(term, true)) return true
                if (!exactShop) return details.any { it.contains(term, ignoreCase = true) }
                return details.any { detail -> detail.split(wordBoundary).any { it.equals(term, ignoreCase = true) } }
            }
            if (terms.all(::matches)) {
                grouped.getOrPut(category) { mutableListOf() }.add(card)
            }
        }
        return categories.keys.mapNotNull { section -> grouped[section]?.let { section to it } }.toMap()
    }

    fun sectionOrder(available: Set<String>, includeAccounting: Boolean): List<String> =
        categories.keys.filter { it in available || (includeAccounting && it == "Finance") }

    fun accountingFirst(region: String?): Boolean = region.equals("VN", ignoreCase = true)

    fun mark(slug: String): Int? = when (slug) {
        "airtable" -> R.drawable.connector_airtable
        "asana" -> R.drawable.connector_asana
        "bitbucket" -> R.drawable.connector_bitbucket
        "box" -> R.drawable.connector_box
        "clickup" -> R.drawable.connector_clickup
        "cloudflare" -> R.drawable.connector_cloudflare
        "confluence" -> R.drawable.connector_confluence
        "discord" -> R.drawable.connector_discord
        "dropbox" -> R.drawable.connector_dropbox
        "figma" -> R.drawable.connector_figma
        "github" -> R.drawable.connector_github
        "gitlab" -> R.drawable.connector_gitlab
        "gmail" -> R.drawable.connector_gmail
        "googlecalendar" -> R.drawable.connector_googlecalendar
        "googledocs" -> R.drawable.connector_googledocs
        "googledrive" -> R.drawable.connector_googledrive
        "googlemaps" -> R.drawable.connector_googlemaps
        "googlemeet" -> R.drawable.connector_googlemeet
        "googlesheets" -> R.drawable.connector_googlesheets
        "googleslides" -> R.drawable.connector_googleslides
        "hubspot" -> R.drawable.connector_hubspot
        "intercom" -> R.drawable.connector_intercom
        "jira" -> R.drawable.connector_jira
        "linear" -> R.drawable.connector_linear
        "miro" -> R.drawable.connector_miro
        "netlify" -> R.drawable.connector_netlify
        "notion" -> R.drawable.connector_notion
        "perplexityai" -> R.drawable.connector_perplexityai
        "reddit" -> R.drawable.connector_reddit
        "sentry" -> R.drawable.connector_sentry
        "shopify" -> R.drawable.connector_shopify
        "spotify" -> R.drawable.connector_spotify
        "stripe" -> R.drawable.connector_stripe
        "supabase" -> R.drawable.connector_supabase
        "telegram" -> R.drawable.connector_telegram
        "todoist" -> R.drawable.connector_todoist
        "trello" -> R.drawable.connector_trello
        "twitter" -> R.drawable.connector_twitter
        "vercel" -> R.drawable.connector_vercel
        "webflow" -> R.drawable.connector_webflow
        "whatsapp" -> R.drawable.connector_whatsapp
        "youtube" -> R.drawable.connector_youtube
        "zendesk" -> R.drawable.connector_zendesk
        "zoom" -> R.drawable.connector_zoom
        else -> null
    }
}
