# Conciliação de horas do SAGA

O código fica inativo quando a variável de servidor `SAGA_LEDGER_STUDENT_IDS` está ausente ou vazia. Na função `admin-users`, uma lista de IDs de alunos do SAGA separada por vírgulas delimita o piloto. O valor `*` inclui todos os alunos vinculados. A variável anterior `SAGA_DEBIT_STUDENT_IDS` continua restrita à importação de débitos, sem conceder permissão para estornos.

## Quando há conferência

A rotina usa a importação de créditos já existente, a sincronização individual e a ação **Conciliar extrato** do administrador. A execução restrita a voos não altera os créditos. Para alunos habilitados, a conferência usa o extrato inteiro, inclusive em importações por intervalo. Não há monitoramento em tempo real.

Os créditos e débitos usam IDs distintos. A referência inclui escola, aluno local, aluno do SAGA e lançamento de origem. O importador também lê marcadores de compras, multas, débitos e adicionais. Taxas de zero hora não viram movimentos de horas. O painel mostra uma comparação de horas contabilizadas, sem criar ajustes para cobrir diferenças e sem efetuar reembolsos.

## Exclusões e recuperação

A exclusão pelo painel precisa de vínculo confirmado, formulário de exclusão no SAGA e confirmação posterior da ausência. Antes de retirar um registro local, a rotina compara duas leituras completas, valida o resumo por modelo e arquiva o documento anterior. Uma compra antiga sem identificação confiável deve ser revisada. O sistema não infere autorização para apagar um documento apenas pela coincidência de horas e data.

Os documentos administrativos ficam na coleção de configurações da plataforma. Os prefixos identificam o estado por aluno (`sl-`), os eventos com cópia do documento (`sh-`), as solicitações de crédito (`mc-`) e o bloqueio por aluno (`lk-`). Um encerramento abrupto pode deixar um bloqueio. Antes de qualquer recuperação, confira a execução anterior e o histórico. O limite de tamanho da configuração também se aplica ao estado por aluno.

As duas plataformas não compartilham uma transação. Se houver timeout, confira o extrato e o marcador antes de repetir um envio. A conciliação seguinte pode recuperar uma compra reservada ou um débito pendente confirmado pelo SAGA. Se o lançamento não estiver confirmado, não crie outro para compensar a diferença sem conferir os dois lados.

## Ativação e revisão

Em 22/12/2026, a função recebeu `SAGA_LEDGER_STUDENT_IDS=*` e `SAGA_LEDGER_REVIEW_THROUGH_ID=763`. A conciliação identifica vínculos existentes inclusive no histórico. Linhas ausentes até esse ID aparecem para revisão e não geram créditos nem débitos retroativos automaticamente. A partir do ID seguinte, a importação usa as verificações de modelo, data, quantidade e duplicidade. Preserve essas variáveis ao publicar a função.

O saldo de Ground utiliza nome do modelo e observações. Compras Ground pagas em produtos conservam o valor financeiro na venda e o valor de referência no registro de custos. Um saldo interno divergente do SAGA bloqueia estornos e aparece no relatório.

## Testes

Os cenários locais em `functions/admin-users/src/sagaLedger.test.cjs` usam dados simulados. A validação em ambiente isolado deve incluir o formato HTML real, o vínculo do aluno, zero lançamentos, mudança de ID, ordem das linhas, exclusão recusada, falha entre gravações, arredondamento e reexecução. A ação de exclusão usa o formulário do SAGA e precisa ser validada em ambiente de teste antes de qualquer ativação em produção.
