package com.openmausbot.companion.ui

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableLongStateOf
import kotlinx.coroutines.delay
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Instance
import java.net.URI
import java.time.Instant
import com.openmausbot.companion.core.ModelOption
import java.text.NumberFormat
import java.util.Locale
import org.json.JSONObject

private val nativeRoutes = mapOf("codex" to "openai", "claudeAgent" to "anthropic", "antigravityAgent" to "gemini",
    "grokAgent" to "grok", "deepseekAgent" to "deepseek")
private val hosts = mapOf("api.openai.com" to "openai", "api.anthropic.com" to "anthropic", "generativelanguage.googleapis.com" to "gemini",
    "api.grok.com" to "grok", "api.x.ai" to "grok", "api.deepseek.com" to "deepseek", "openrouter.ai" to "openrouter")
private val labels = mapOf("fast" to R.string.guide_fast, "analysis" to R.string.guide_analysis, "games" to R.string.guide_games,
    "debug" to R.string.guide_debug, "fix" to R.string.guide_fix, "classify" to R.string.guide_classify, "docs" to R.string.guide_docs,
    "code" to R.string.guide_code, "steps" to R.string.guide_steps, "economy" to R.string.guide_economy)
private fun readAsset(context: Context, name: String) = context.assets.open("model-guidance/$name").bufferedReader().use { JSONObject(it.readText()) }

internal data class ModelDisplayGuide(val strength: String?, val rates: List<String>)

internal class PickerModelGuidance(private val context: Context, locale: Locale) {
    private val topics = readAsset(context, "models.json")
    private val prices = readAsset(context, "prices.json")
    private val review = readAsset(context,"review.json")
    private val reviewedAt = Instant.parse(review.getString("verifiedAt")).toEpochMilli()
    private val expiresAt = Instant.parse(review.getString("validUntil")).toEpochMilli()
    private val clock = mutableLongStateOf(System.currentTimeMillis())
    suspend fun tick(instance: Instance?) {
        while (true) {
            val now=System.currentTimeMillis()
            clock.longValue=now
            val boundaries=listOfNotNull(reviewedAt,expiresAt)+instance?.models?.options.orEmpty().mapNotNull { it.tokenRates?.expiresAt }
            val next=boundaries.filter { it>now }.minOrNull() ?: (now+60000)
            delay((next-now).coerceIn(1,60000))
        }
    }
    private val fmt = NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = 24 }
    private fun valid(n: Double?) = n != null && n.isFinite() && n >= 0 && n <= 9007199254740991.0
    private fun rates(instance: Instance, option: ModelOption, route: String?): List<String> {
        if (instance.access == "subscription" || instance.snapshot.billing == "subscription") return listOf(context.getString(R.string.guide_rate_non_api))
        val missing = listOf(context.getString(R.string.guide_rate_unknown))
        if (route == null || instance.access != "api" || (instance.url == null && (instance.instanceId != route || instance.codexEndpoint != null || instance.claudeEndpoint != null)) || instance.customHeaders != null || instance.managed != null ||
            instance.policy != null || instance.trialCredit != null || instance.claudeBedrock != null ||
            instance.managedModels != null || instance.placeholderKey || instance.snapshot.chatgptPlan == true ||
            instance.snapshot.freeFallback == true) return missing
        val now = clock.longValue
        val live = option.tokenRates?.takeIf { q -> (q.expiresAt ?: 0) > now && valid(q.inputUsdPerMillion) && valid(q.outputUsdPerMillion) &&
            (q.maxContextExclusive?.let { it > 0 } != false) &&
            ((q.maxInputUsdPerMillion == null && q.maxOutputUsdPerMillion == null) ||
                (valid(q.maxInputUsdPerMillion) && valid(q.maxOutputUsdPerMillion) && q.maxInputUsdPerMillion!! >= q.inputUsdPerMillion!! && q.maxOutputUsdPerMillion!! >= q.outputUsdPerMillion!!)) }
        val row = if (live == null && option.tokenRates == null && route != "openrouter" && now >= reviewedAt && now < expiresAt) prices.optJSONObject(route)?.optJSONArray(option.id) else null
        val a = live?.inputUsdPerMillion ?: row?.optDouble(0)
        val b = live?.outputUsdPerMillion ?: row?.optDouble(1)
        if (!valid(a) || !valid(b)) return missing
        val kind = row?.optString(2).orEmpty()
        val aMax=live?.maxInputUsdPerMillion ?: if (kind=="range") row?.optDouble(3) else null
        val bMax=live?.maxOutputUsdPerMillion ?: if (kind=="range") row?.optDouble(4) else null
        val threshold = live?.maxContextExclusive?.let {
            when (it) {272001L -> "≤272k"; 100001L -> "≤100k"; 200000L -> "<200k";
                else -> "<"+fmt.format(it)}
        } ?: kind.takeIf { it.isNotEmpty() && it!="range" }.orEmpty()
        val tier=if(threshold.isNotEmpty()) " ("+context.getString(R.string.guide_rate_input)+" "+threshold+")" else ""
        val approx = if (live?.estimated == true || route == "openrouter") "≈ " else ""
        fun format(v: Double)=if(v>0 && v<0.000001) "<"+fmt.format(0.000001) else fmt.format(v)
        fun line(label: Int, amount: Double, maximum: Double?): String =
            context.getString(label)+": "+approx+format(amount)+
                (if(valid(maximum) && maximum!!>=amount) "–"+format(maximum) else "")+" USD/1M"+tier
        return listOf(line(R.string.guide_rate_input, a!!, aMax), line(R.string.guide_rate_output, b!!, bMax))
    }
    fun detail(instance: Instance?, id: String): ModelDisplayGuide? {
        if (instance == null || !instance.snapshot.isAvailable || instance.snapshot.authenticated == false || instance.snapshot.unverified || instance.modelsUnconfirmed) return null
        val option = instance.models.options.firstOrNull { it.id == id } ?: return null
        if (!option.canChat) return null
        val route = if (instance.url != null) runCatching { URI(instance.url) }.getOrNull()?.let {
            val r=hosts[it.host]
            val canonical = when (r) {
                "openrouter" -> it.path in listOf("", "/", "/api/v1", "/api/v1/")
                "gemini" -> it.path in listOf("","/","/v1","/v1/","/v1beta","/v1beta/","/v1beta/openai","/v1beta/openai/")
                else -> it.path in listOf("", "/", "/v1","/v1/")
            }
            if (it.scheme == "https" && it.port in listOf(-1,443) && it.userInfo == null && it.query == null && it.fragment == null && canonical) r else null
        } else if (instance.access == "custom") null else nativeRoutes[instance.driverKind] ?:
            instance.instanceId.takeIf { instance.driverKind == "openai-compat" && instance.access == "api" && topics.has(it) }
        val value = route?.let { topics.optJSONObject(it)?.opt(id) }
        val topicKeys = when(value) {
            is String -> listOf(value)
            is org.json.JSONArray -> (0 until value.length()).map { value.optString(it) }
            else -> emptyList()
        }
        val strength=topicKeys.mapNotNull { labels[it]?.let(context::getString) }.joinToString(" · ").takeIf { it.isNotBlank() }
        return ModelDisplayGuide(strength,rates(instance, option, route))
    }
}

@Composable
internal fun rememberModelGuidance(instance: Instance? = null): PickerModelGuidance {
    val context = LocalContext.current
    val locale = LocalConfiguration.current.locales[0]
    val guide=remember(context, locale) { PickerModelGuidance(context, locale) }
    LaunchedEffect(guide,instance?.models?.options) { guide.tick(instance) }
    return guide
}
