package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialogDefaults
import androidx.compose.material3.BasicAlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp

internal val loginFieldShape = RoundedCornerShape(CompanionSpacing.section)

/** Keep the accessible label in the field's semantics, above the outline.
 * A floating label can rewrap on focus and move the submit button. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SignInSecretField(
    value: String,
    onChange: (String) -> Unit,
    label: String,
    enabled: Boolean,
    options: KeyboardOptions,
    modifier: Modifier = Modifier,
) {
    val interaction = remember { MutableInteractionSource() }
    val mask = remember { PasswordVisualTransformation() }
    BasicTextField(
        value = value, onValueChange = onChange, enabled = enabled, singleLine = true,
        modifier = modifier.fillMaxWidth(), keyboardOptions = options,
        textStyle = MaterialTheme.typography.bodyLarge.copy(
            color = MaterialTheme.colorScheme.onSurface, textDirection = TextDirection.Ltr,
        ),
        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
        visualTransformation = mask, interactionSource = interaction,
    ) { field ->
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(label, style = MaterialTheme.typography.bodySmall)
            androidx.compose.foundation.layout.Box(Modifier.fillMaxWidth().heightIn(min = OutlinedTextFieldDefaults.MinHeight)) {
                OutlinedTextFieldDefaults.DecorationBox(
                    value = value, innerTextField = field, enabled = enabled, singleLine = true,
                    visualTransformation = mask, interactionSource = interaction,
                    container = { OutlinedTextFieldDefaults.Container(
                        enabled = enabled, isError = false, interactionSource = interaction, shape = loginFieldShape,
                    ) },
                )
            }
        }
    }
}

/** Keep the explicit sign-in action reachable while the keyboard resizes the form. */
@Composable
internal fun LoginViewport(
    modifier: Modifier,
    confirm: @Composable () -> Unit,
    welcome: Boolean = false,
    body: @Composable () -> Unit,
) {
    BoxWithConstraints(modifier.imePadding()) {
        val pin = maxHeight >= 224.dp * LocalDensity.current.fontScale
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            Column(Modifier.weight(1f, fill = welcome).verticalScroll(rememberScrollState()),
                verticalArrangement = if (welcome) androidx.compose.foundation.layout.Arrangement.aligned(
                    androidx.compose.ui.BiasAlignment.Vertical(-0.18f)) else androidx.compose.foundation.layout.Arrangement.Top) {
                body()
                if (!pin) LoginActions(confirm)
            }
            if (pin) LoginActions(confirm)
        }
    }
}

@Composable
private fun LoginActions(confirm: @Composable () -> Unit) {
    Column(Modifier.widthIn(max = 460.dp).fillMaxWidth().padding(horizontal = 24.dp, vertical = 8.dp)) {
        confirm()
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun MobileFormDialog(
    title: String,
    close: () -> Unit,
    body: @Composable () -> Unit,
    confirm: @Composable () -> Unit,
    dismiss: @Composable () -> Unit,
    pinLogin: Boolean = false,
) {
    BasicAlertDialog(onDismissRequest = close) {
        Surface(shape = AlertDialogDefaults.shape, color = AlertDialogDefaults.containerColor) {
            if (pinLogin) {
                LoginViewport(Modifier.fillMaxWidth(), confirm = confirm) {
                    Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp).padding(top = 16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
                        body()
                        dismiss()
                    }
                }
            } else Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(24.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Text(
                    title,
                    modifier = Modifier.semantics { heading() },
                    style = MaterialTheme.typography.headlineSmall,
                )
                body()
                FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    dismiss()
                    confirm()
                }
            }
        }
    }
}
