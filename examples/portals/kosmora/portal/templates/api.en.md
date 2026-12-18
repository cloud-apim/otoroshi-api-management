{% columns .k-glance %}
{% column %}
At a glance {% .k-eyebrow %}

{% $api.description %} {% .k-lead %}

Called at {% $api.baseUrl %} {% .k-base %}

{% button href="#plans" %}See the plans{% /button %} {% button href="page:quickstart" kind="secondary" %}Quickstart{% /button %} {% .k-actions %}
{% /column %}
{% column %}
{% if equals($api.slug, "imagery") %}
![Fields seen from orbit](assets/scenes/fields.svg) {% .k-art %}
{% else equals($api.slug, "tasking") /%}
![A coast seen from orbit](assets/scenes/coast.svg) {% .k-art %}
{% else equals($api.slug, "change-detection") /%}
![A city seen from orbit](assets/scenes/city.svg) {% .k-art %}
{% else /%}
![The Earth and its orbits](assets/earth.svg) {% .k-art %}
{% /if %}
{% /column %}
{% /columns %}

{% if equals($api.slug, "imagery") %}
{% columns .k-figures %}
{% column %}
### 14 years {% .k-num %}

of archive, every place every three days
{% /column %}
{% column %}
### 3 sensors {% .k-num %}

optical, multispectral, radar
{% /column %}
{% column %}
### 21 zooms {% .k-num %}

of tiles, for any map library
{% /column %}
{% /columns %}
{% /if %}

{% if equals($api.slug, "tasking") %}
{% callout type="warning" title="Reviewed before the first capture" %}
A capture moves a satellite: the plans of Tasking are reviewed by our mission team, within the working day.
{% /callout %}
{% /if %}

{% if equals($api.slug, "atmosphere") %}
{% callout type="info" title="In beta" %}
The layers and their units may still change before 1.0 — read the **Announcements** tab.
{% /callout %}
{% /if %}

## Plans {% #plans .k-section %}

Every plan of {% $api.name %}, what it gives, and how to subscribe. {% .k-sub %}

{% plans api=$api.slug /%}

{% callout type="info" title="Try it from this page" %}
The **API reference** tab sends every call through the gateway, with the key of one of your subscriptions.
{% /callout %}
