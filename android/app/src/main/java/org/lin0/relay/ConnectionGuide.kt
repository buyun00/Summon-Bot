package org.lin0.relay

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

@Composable
fun SummonConnectionGuide(store: SummonStore, scope: CoroutineScope) {
    val palette = LocalSummonPalette.current
    var isRegister by remember { mutableStateOf(false) }
    var hubURL by remember { mutableStateOf(SummonApiClient.DEFAULT_HUB_URL) }
    val hubs = listOf(SummonApiClient.DISCOVERY, SummonApiClient.MAINLAND, SummonApiClient.GLOBAL)
    var showAdvanced by remember { mutableStateOf(SummonApiClient.DEFAULT_HUB_URL !in hubs) }
    var inviteCode by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var displayName by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    Column(
        Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()
            .verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        LanguageButton()
        Text("Summon Bot", style = MaterialTheme.typography.labelLarge)
        Text(tr("mobile.guide.title"), style = MaterialTheme.typography.headlineMedium)
        Text(tr("mobile.guide.subtitle"), color = palette.textSecondary)

        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (!isRegister) {
                Button(onClick = { isRegister = false }, modifier = Modifier.weight(1f)) { Text(tr("mobile.guide.tab_login")) }
                OutlinedButton(onClick = { isRegister = true }, modifier = Modifier.weight(1f)) { Text(tr("mobile.guide.tab_register")) }
            } else {
                OutlinedButton(onClick = { isRegister = false }, modifier = Modifier.weight(1f)) { Text(tr("mobile.guide.tab_login")) }
                Button(onClick = { isRegister = true }, modifier = Modifier.weight(1f)) { Text(tr("mobile.guide.tab_register")) }
            }
        }

        if (isRegister) {
            OutlinedTextField(
                inviteCode, { inviteCode = it },
                label = { Text(tr("mobile.guide.invite_code")) },
                placeholder = { Text(tr("mobile.guide.invite_placeholder")) },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
                enabled = !saving,
            )
        }
        OutlinedTextField(
            username, { username = it },
            label = { Text(tr("mobile.guide.username")) },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            enabled = !saving,
        )
        if (isRegister) {
            OutlinedTextField(
                displayName, { displayName = it },
                label = { Text(tr("mobile.guide.display_name_optional")) },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
                enabled = !saving,
            )
        }
        OutlinedTextField(
            password, { password = it },
            label = { Text(if (isRegister) tr("mobile.guide.password_min") else tr("mobile.guide.password")) },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            visualTransformation = PasswordVisualTransformation(),
            enabled = !saving,
        )

        Text(tr("mobile.guide.region"), style = MaterialTheme.typography.labelLarge)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            val labels = listOf(tr("mobile.guide.region_auto"), tr("mobile.guide.region_cn"), tr("mobile.guide.region_global"))
            hubs.forEachIndexed { index, url ->
                FilterChip(selected = hubURL == url, enabled = !saving, onClick = { hubURL = url },
                    label = { Text(labels[index]) }, modifier = Modifier.weight(1f))
            }
        }
        TextButton(onClick = { showAdvanced = !showAdvanced }, enabled = !saving) {
            Text(if (showAdvanced) tr("mobile.guide.custom_hub_hide") else tr("mobile.guide.custom_hub_show"))
        }
        if (showAdvanced) {
            OutlinedTextField(
                hubURL, { hubURL = it },
                label = { Text(tr("mobile.guide.hub_url")) },
                placeholder = { Text("https://hub.example.com") },
                modifier = Modifier.fillMaxWidth(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                singleLine = true,
                enabled = !saving,
            )
        }

        val canSubmit = !saving && username.isNotBlank() && password.isNotEmpty()
            && (hubURL.isNotBlank() || SummonApiClient.DEFAULT_HUB_URL.isNotBlank())
            && (!isRegister || inviteCode.isNotBlank())
        Button(
            enabled = canSubmit,
            modifier = Modifier.fillMaxWidth(),
            onClick = {
                saving = true; error = null
                scope.launch {
                    try {
                        if (isRegister) {
                            store.registerHub(hubURL, inviteCode, username, password, displayName)
                        } else {
                            store.loginHub(hubURL, username, password)
                        }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (failure: Exception) {
                        error = failure.localizedMessage ?: tr("mobile.guide.connect_failed")
                    } finally {
                        saving = false
                    }
                }
            },
        ) {
            Text(if (saving) tr("mobile.guide.connecting") else if (isRegister) tr("mobile.guide.register_connect") else tr("account.sign_in"))
        }
        error?.let { Text(it, color = palette.warn) }
    }
}
