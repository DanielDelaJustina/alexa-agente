"""Disjuntor de gastos: desliga o faturamento do projeto quando o orçamento estoura.

Recebe as notificações do orçamento via Pub/Sub. O Google envia várias por dia,
então só age quando o gasto real atinge o valor do orçamento.
"""
import base64
import json
import os

import functions_framework
from google.cloud import billing_v1

PROJECT_ID = os.environ["GCP_PROJECT_ID"]
PROJECT_NAME = f"projects/{PROJECT_ID}"


@functions_framework.cloud_event
def disjuntor(cloud_event):
    dados = json.loads(base64.b64decode(cloud_event.data["message"]["data"]))
    gasto = dados["costAmount"]
    orcamento = dados["budgetAmount"]
    print(f"Gasto atual: {gasto} / orçamento: {orcamento} {dados.get('currencyCode', '')}")

    # Teste manual: publicar {"teste": true, ...} simula sem desligar nada
    if dados.get("teste"):
        print("Mensagem de teste recebida — nenhuma ação tomada.")
        return

    if gasto < orcamento:
        print("Abaixo do teto, nada a fazer.")
        return

    cliente = billing_v1.CloudBillingClient()
    info = cliente.get_project_billing_info(name=PROJECT_NAME)
    if not info.billing_enabled:
        print("Faturamento já está desligado.")
        return

    cliente.update_project_billing_info(
        name=PROJECT_NAME,
        project_billing_info=billing_v1.ProjectBillingInfo(billing_account_name=""),
    )
    print(f"TETO ATINGIDO: faturamento desligado no projeto {PROJECT_ID}.")
