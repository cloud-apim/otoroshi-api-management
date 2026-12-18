{% columns .k-glance %}
{% column %}
En bref {% .k-eyebrow %}

{% $api.description %} {% .k-lead %}

Appelée à {% $api.baseUrl %} {% .k-base %}

{% button href="#plans" %}Voir les plans{% /button %} {% button href="page:quickstart" kind="secondary" %}Démarrage{% /button %} {% .k-actions %}
{% /column %}
{% column %}
{% if equals($api.slug, "imagery") %}
![Des champs vus d'orbite](assets/scenes/fields.svg) {% .k-art %}
{% else equals($api.slug, "tasking") /%}
![Une côte vue d'orbite](assets/scenes/coast.svg) {% .k-art %}
{% else equals($api.slug, "change-detection") /%}
![Une ville vue d'orbite](assets/scenes/city.svg) {% .k-art %}
{% else /%}
![La Terre et ses orbites](assets/earth.svg) {% .k-art %}
{% /if %}
{% /column %}
{% /columns %}

{% if equals($api.slug, "tasking") %}
{% callout type="warning" title="Étudié avant la première prise de vue" %}
Une prise de vue déplace un satellite : les plans de Tasking sont étudiés par notre équipe mission, dans la journée.
{% /callout %}
{% /if %}

## Plans {% #plans .k-section %}

Chaque plan de {% $api.name %}, ce qu'il donne, et comment y souscrire. {% .k-sub %}

{% plans api=$api.slug /%}
