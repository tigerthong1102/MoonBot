// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import com.openmausbot.companion.core.Instance
import com.openmausbot.companion.core.ModelSelection

data class ModelChoice(val id: String, val label: String)

object ModelRules {
    const val FOOTER: String =
        "Provider accounts and API keys stay on your computer. Default sends no reasoning " +
            "level and lets the provider decide."

    const val LOADING: String = "Loading models"
    const val NONE_AVAILABLE: String = "No model providers are available"
    const val CURRENT_PROVIDER_UNAVAILABLE: String = "Current provider (unavailable)"
    const val DEFAULT_EFFORT_LABEL: String = "Default"

    private const val BUSY_NOTE: String = "Stop this bot before changing its model."
    private const val UNAVAILABLE_NOTE: String = "Choose an available provider to change this bot's model."

    fun providerSelectable(instance: Instance?): Boolean =
        instance != null && instance.snapshot.isAvailable && instance.snapshot.authenticated != false &&
            !instance.snapshot.unverified && !instance.modelsUnconfirmed && instance.policy == null

    fun offeredModels(instance: Instance?): Set<String> =
        if (!providerSelectable(instance) || instance == null) emptySet()
        else instance.models.options.filter { it.canChat && it.id.isNotBlank() }.map { it.id }.toSet() -
            instance.models.otherModels.map { it.id }.toSet()

    fun instanceChoices(instances: List<Instance>, saved: ModelSelection): List<Instance> {
        val available = instances.filter { providerSelectable(it) }
        val current = instances.firstOrNull { it.instanceId == saved.instanceId }
        return if (current != null && !providerSelectable(current)) listOf(current) + available else available
    }

    fun providerMissing(instances: List<Instance>, selectedInstanceId: String): Boolean =
        instances.none { it.instanceId == selectedInstanceId }

    fun modelChoices(instance: Instance?, selectedModelId: String): List<ModelChoice> {
        if (instance == null) {
            return if (selectedModelId.isEmpty()) emptyList() else listOf(ModelChoice(selectedModelId, selectedModelId))
        }
        val seen = mutableSetOf<String>()
        val out = mutableListOf<ModelChoice>()
        val default = instance.models.defaultModel
        if (default.isNotEmpty() && seen.add(default)) {
            val label = instance.models.options.firstOrNull { it.id == default }?.label ?: default
            out += ModelChoice(default, label)
        }
        for (option in instance.models.options + instance.models.otherModels) {
            if (seen.add(option.id)) out += ModelChoice(option.id, option.label)
        }
        if (selectedModelId.isNotEmpty() && seen.add(selectedModelId)) {
            out += ModelChoice(selectedModelId, selectedModelId)
        }
        return out
    }

    fun filterModels(choices: List<ModelChoice>, query: String): List<ModelChoice> {
        val term = query.trim()
        return if (term.isEmpty()) choices else choices.filter {
            it.id.contains(term, ignoreCase = true) || it.label.contains(term, ignoreCase = true)
        }
    }

    fun effortLevels(instance: Instance?, model: String? = null): List<String> {
        val option = instance?.models?.options?.firstOrNull { it.id == model }
        if (model != null && model !in offeredModels(instance)) return emptyList()
        val levels = if (instance?.capabilities?.modelVariants == true)
            option?.variants?.map { it.id }.orEmpty() else option?.effortLevels ?: instance?.capabilities?.effortLevels.orEmpty()
        return levels.filter { it.isNotBlank() }.distinct()
    }

    fun selection(instance: Instance?, instanceId: String, id: String, level: String?): ModelSelection =
        if (instance?.capabilities?.modelVariants == true) ModelSelection(instanceId, id, variant = level)
        else ModelSelection(instanceId, id, effort = level)

    fun levelAfterPick(instance: Instance?, model: String, old: ModelSelection): String? {
        if (old.instanceId == instance?.instanceId && old.model == model) return old.variant ?: old.effort
        val offered = effortLevels(instance, model)
        return (old.variant ?: old.effort)?.takeIf { old.instanceId == instance?.instanceId && it in offered } ?: "medium".takeIf { it in offered }
    }

    fun canApply(
        loaded: Boolean,
        botBusy: Boolean?,
        instance: Instance?,
        draft: ModelSelection,
        saved: ModelSelection,
    ): Boolean {
        if (!loaded || botBusy == true || instance == null || draft.instanceId != instance.instanceId) return false
        val modelOffered = draft.model in offeredModels(instance)
        val offered = effortLevels(instance, draft.model)
        val usesVariants = instance.capabilities?.modelVariants == true
        return modelOffered && (draft.effort == null || (!usesVariants && draft.effort in offered)) &&
            (draft.variant == null || (usesVariants && draft.variant in offered)) && draft != saved
    }

    fun defaultsFor(instance: Instance, saved: ModelSelection): ModelSelection =
        if (instance.instanceId == saved.instanceId) {
            selection(instance, instance.instanceId, saved.model, (saved.variant ?: saved.effort)?.takeIf { it in effortLevels(instance, saved.model) })
        } else {
            val offered = offeredModels(instance)
            val model = instance.models.defaultModel.takeIf { it in offered }.orEmpty()
            selection(instance, instance.instanceId, model, "medium".takeIf { it in effortLevels(instance, model) })
        }

    fun note(botBusy: Boolean?, instance: Instance?): String? = when {
        botBusy == true -> BUSY_NOTE
        !providerSelectable(instance) -> UNAVAILABLE_NOTE
        else -> null
    }

    fun instanceLabel(instance: Instance): String {
        val name = instance.displayName?.trim()?.takeIf { it.isNotEmpty() } ?: instance.instanceId
        return if (providerSelectable(instance)) name else "$name (Unavailable)"
    }

    fun effortLabel(effort: String): String = when (effort.lowercase()) {
        "xhigh" -> "X-High"
        else -> effort.replaceFirstChar { it.uppercase() }
    }
}
